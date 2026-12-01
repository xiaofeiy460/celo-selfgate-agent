FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY contracts ./contracts
COPY attribution-tag.txt agent-registration.json ./
ENV NODE_ENV=production
CMD ["node", "src/server.js"]
