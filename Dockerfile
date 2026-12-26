FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV PORT=4550
ENV DATA_DIR=/var/data
VOLUME ["/var/data"]

EXPOSE 4550
CMD ["node", "--no-warnings", "server.js"]
