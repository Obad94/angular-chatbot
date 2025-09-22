import { Component, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import MarkdownIt from 'markdown-it';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

interface Message {
  text: string;
  sender: 'user' | 'bot';
  timestamp: Date;
  htmlContent?: SafeHtml;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent {
  messages: Message[] = [];
  userInput = '';
  isLoading = false;
  streamingMessage = '';
  private md: MarkdownIt;

  constructor(private http: HttpClient, private ngZone: NgZone, private sanitizer: DomSanitizer) {
    this.md = new MarkdownIt({
      html: true,
      breaks: true,
      linkify: true,
      typographer: true
    });
    
    // Enable additional markdown features for better formatting
    this.md.enable(['table', 'strikethrough']);
  }

  parseMarkdown(text: string): SafeHtml {
    try {
      const html = this.md.render(text);
      return this.sanitizer.bypassSecurityTrustHtml(html);
    } catch (error) {
      const html = text.replace(/\n/g, '<br>');
      return this.sanitizer.bypassSecurityTrustHtml(html);
    }
  }

  updateBotMessageContent(botMessage: Message, content: string) {
    // Append content exactly as received
    botMessage.text += content;
    
    console.log('Current bot message text:', botMessage.text); // Debug log
    
    try {
      // Parse the complete markdown text
      const html = this.md.render(botMessage.text);
      console.log('Rendered HTML:', html); // Debug log
      botMessage.htmlContent = this.sanitizer.bypassSecurityTrustHtml(html);
    } catch (error) {
      console.error('Markdown parsing error:', error);
      // Fallback: convert line breaks and preserve basic formatting
      const html = botMessage.text
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>') // Bold
        .replace(/\*(.*?)\*/g, '<em>$1</em>') // Italic
        .replace(/\n/g, '<br>') // Line breaks
        .replace(/###\s*(.*?)(<br>|$)/g, '<h3>$1</h3>') // H3 headers
        .replace(/##\s*(.*?)(<br>|$)/g, '<h2>$1</h2>') // H2 headers
        .replace(/#\s*(.*?)(<br>|$)/g, '<h1>$1</h1>'); // H1 headers
      console.log('Fallback HTML:', html); // Debug log
      botMessage.htmlContent = this.sanitizer.bypassSecurityTrustHtml(html);
    }
  }

  async sendMessage() {
    if (!this.userInput.trim() || this.isLoading) return;

    const userMessage = this.userInput;
    this.messages.push({
      text: userMessage,
      sender: 'user',
      timestamp: new Date()
    });

    this.userInput = '';
    this.isLoading = true;
    this.streamingMessage = '';

    const botMessage: Message = {
      text: '',
      sender: 'bot',
      timestamp: new Date()
    };
    this.messages.push(botMessage);

    // Always use backend SSE proxy; if SSE can't open, fallback to POST streaming
    const eventSource = new EventSource(`http://localhost:3000/api/chat?prompt=${encodeURIComponent(userMessage)}`);
    let sseOpened = false;

    eventSource.onopen = () => {
      sseOpened = true;
    };

    eventSource.onmessage = (event) => {
      this.ngZone.run(() => {
        if ((event.data || '').trim() === '[DONE]') {
          eventSource.close();
          this.isLoading = false;
          return;
        }

        // Treat empty SSE chunks as newline to preserve structure when servers split lines
        if (event.data === '') {
          this.updateBotMessageContent(botMessage, '\n');
          return;
        }

        try {
          const data = event.data || '';
          console.log('Received SSE data:', data); // Debug log
          
          // Check if it's JSON or plain text
          const trimmed = data.trim();
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            // Handle JSON format
            const parsed = JSON.parse(trimmed);
            if (parsed.error) {
              botMessage.text = 'Error: ' + parsed.error;
              botMessage.htmlContent = this.parseMarkdown(botMessage.text);
              eventSource.close();
              this.isLoading = false;
            } else if (parsed.choices && parsed.choices[0]?.delta?.content) {
              this.updateBotMessageContent(botMessage, parsed.choices[0].delta.content);
            }
          } else {
            // Handle plain text - add newline to preserve line structure
            this.updateBotMessageContent(botMessage, data + '\n');
          }
        } catch (e) {
          // If it's not JSON, treat it as plain text markdown content
          this.updateBotMessageContent(botMessage, event.data + '\n');
        }
      });
    };

    eventSource.onerror = () => {
      this.ngZone.run(() => {
        // Fallback to POST streaming only if SSE didn't open at all
        if (!sseOpened) {
          eventSource.close();
          this.streamChat(userMessage, botMessage);
        } else {
          // If it opened but errored mid-stream, stop with an error message
          eventSource.close();
          if (!botMessage.text) {
            botMessage.text = 'Connection interrupted.';
            botMessage.htmlContent = this.parseMarkdown(botMessage.text);
          }
          this.isLoading = false;
        }
      });
    };
  }

  // Removed direct external streaming; always proxy through backend

  private streamChat(prompt: string, botMessage: Message) {
    fetch('http://localhost:3000/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt })
    })
    .then(response => {
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      const processStream = async () => {
        if (!reader) return;
        
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            this.ngZone.run(() => { this.isLoading = false; });
            break;
          }

          const chunk = decoder.decode(value);
          const lines = chunk.split('\n');
          
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const data = line.substring(6);
              if (data === '[DONE]') {
                this.isLoading = false;
                return;
              }
              
              try {
                const parsed = JSON.parse(data);
                if (parsed.choices?.[0]?.delta?.content) {
                  this.ngZone.run(() => { 
                    this.updateBotMessageContent(botMessage, parsed.choices[0].delta.content);
                  });
                }
              } catch (e) {
                // Handle non-JSON data
              }
            }
          }
        }
      };

      processStream();
    })
    .catch(error => {
      console.error('Error:', error);
      this.ngZone.run(() => {
        botMessage.text = 'Connection error. Please try again.';
        botMessage.htmlContent = this.parseMarkdown(botMessage.text);
        this.isLoading = false;
      });
    });
  }
}