FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
COPY apps/server/package*.json apps/server/
COPY apps/web/package*.json apps/web/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8787 DATA_DIR=/app/data
COPY --from=build /app/package*.json ./
COPY --from=build /app/apps/server/package*.json apps/server/
COPY --from=build /app/apps/web/package*.json apps/web/
RUN npm ci --omit=dev
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
VOLUME ["/app/data"]
EXPOSE 8787
CMD ["node", "apps/server/dist/server.js"]
