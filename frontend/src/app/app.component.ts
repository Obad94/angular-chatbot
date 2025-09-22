import { Component, NgZone } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { marked } from 'marked';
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

  constructor(private http: HttpClient, private ngZone: NgZone, private sanitizer: DomSanitizer) {
    // Configure marked options
    marked.setOptions({
      breaks: true,
      gfm: true
    });
  }

  parseMarkdown(text: string): SafeHtml {
    const html = marked.parse(text, { async: false }) as string;
    return this.sanitizer.bypassSecurityTrustHtml(html);
  }

  updateBotMessageContent(botMessage: Message, content: string) {
    // Handle newlines explicitly - if content is just a newline, add it
    if (content === '\n' || content.trim() === '') {
      botMessage.text += content === '\n' ? '\n' : (content || '');
    } else {
      botMessage.text += content;
    }
    
    // Apply basic formatting to maintain readability during streaming
    let formattedText = botMessage.text;
    
    // Clean up any escaped newlines and ensure proper formatting
    formattedText = formattedText
      .replace(/\\n/g, '\n')  // Convert escaped newlines to actual newlines
      .replace(/\n{3,}/g, '\n\n')  // Limit consecutive newlines to max 2
      // Fix corrupted bullet points: ". Item" at start of line should be "- Item"
      .replace(/(\n|^)\s*\.\s+([A-Z][^-\n]*?)\s*-/g, '$1- $2 -')
      // Alternative: if it's clearly a menu item, use bullet points
      .replace(/(\n|^)\s*\.\s+(\*\*[^*]+\*\*)/g, '$1- $2')
      // Remove excessive spacing around bullet points
      .replace(/\n\s*\n\s*(-\s+)/g, '\n$1')  // Remove double newlines before bullet points
      // Clean up spacing before headers but keep minimal spacing
      .replace(/\n{2,}(\*\*|###|##|#)/g, '\n\n$1')  // Max 2 newlines before headers
      // Add line break before final messages starting with "If you need"
      .replace(/([.!?])\s*(If you need more information)/g, '$1\n\n$2')
      // Add line break before "Feel free to ask"
      .replace(/([.!?])\s*(Feel free to ask)/g, '$1\n\n$2')
      // Add line break before UUID
      .replace(/([.!?])\s*(\[\[UUID\]\])/g, '$1\n\n$2')
      // Clean up Euro symbols that got separated
      .replace(/€\s*\./g, '€.')
      .replace(/€\s*(\d)/g, '€$1')
      // Remove excessive newlines between list items
      .replace(/(-\s+[^\n]+)\n{2,}(-\s+)/g, '$1\n$2')  // Single newline between bullet points
      // Clean up final spacing
      .replace(/\n{4,}/g, '\n\n\n');  // Max 3 consecutive newlines
    
    // Update the HTML content with parsed markdown
    botMessage.htmlContent = this.parseMarkdown(formattedText);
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

        // Handle empty data chunks as newlines
        if (event.data === '') {
          this.updateBotMessageContent(botMessage, '\n');
          return;
        }

        try {
          const data = JSON.parse(event.data);
          if (data.error) {
            botMessage.text = 'Error: ' + data.error;
            botMessage.htmlContent = this.parseMarkdown(botMessage.text);
            eventSource.close();
            this.isLoading = false;
          } else if (data.choices && data.choices[0]?.delta?.content) {
            this.updateBotMessageContent(botMessage, data.choices[0].delta.content);
          } else if (typeof data === 'string') {
            this.updateBotMessageContent(botMessage, data);
          }
        } catch (e) {
          // If it's not JSON, treat it as plain text content
          this.updateBotMessageContent(botMessage, event.data);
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