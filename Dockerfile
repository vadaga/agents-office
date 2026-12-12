FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends sqlite3 ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

RUN npm run build
RUN mkdir -p /data/brain /data && cp -a /app/brain/. /data/brain/

ENV NODE_ENV=production
ENV PORT=10000
ENV DATA_DIR=/data
ENV AO_BRAIN=/data/brain

EXPOSE 10000
CMD ["npm", "start"]
