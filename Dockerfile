FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY backend ./
COPY src /app/src

# Uploaded candidate images are kept here. Mount a volume on it to keep them.
RUN mkdir -p /app/uploads && chown -R node:node /app/uploads
ENV UPLOADS_DIR=/app/uploads

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
