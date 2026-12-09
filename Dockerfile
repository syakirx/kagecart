FROM node:22-alpine

WORKDIR /app

# Install production dependencies first for better layer caching
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

# Copy application source, static frontend, and companion extension assets
COPY src ./src
COPY public ./public
COPY extension ./extension

# Persistent SQLite data directory owned by non-root node user
RUN mkdir -p /app/data && chown -R node:node /app

USER node

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3456 \
    DATA_DIR=/app/data \
    APP_NAME=KageCart

EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
