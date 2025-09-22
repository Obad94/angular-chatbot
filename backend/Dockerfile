FROM node:18-alpine3.19 AS build
WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .

# Use distroless for final image
FROM gcr.io/distroless/nodejs18
WORKDIR /app
COPY --from=build /app /app
EXPOSE 3000
CMD ["server.js"]