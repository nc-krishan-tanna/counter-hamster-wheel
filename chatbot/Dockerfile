# chatbot image. Build from the repository root: docker build -f chatbot/Dockerfile .
FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY db/package.json db/
COPY connectors/package.json connectors/
COPY api/package.json api/
COPY worker/package.json worker/
COPY chatbot/package.json chatbot/
COPY web/package.json web/
COPY e2e/package.json e2e/
RUN npm ci --omit=dev --workspace chatbot --ignore-scripts && npm cache clean --force

FROM node:26-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY chatbot/package.json chatbot/
COPY chatbot/src chatbot/src
USER node
EXPOSE 3100 3101
CMD ["node", "chatbot/src/main.ts"]
