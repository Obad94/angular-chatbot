FROM node:18-alpine3.19 as build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build


# Use distroless/nginx for final image
FROM nginx:alpine
COPY --from=build /app/dist/chatbot/browser /usr/share/nginx/html
EXPOSE 80