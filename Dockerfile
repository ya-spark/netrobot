# NetroBot in a container. The data folder is a volume, so it stays on your computer.
FROM node:24-slim AS build
WORKDIR /src
COPY . .
RUN npm ci && npm run build && node scripts/package.mjs

FROM node:24-slim
COPY --from=build /src/dist/netrobot /opt/netrobot
RUN mkdir /data && chown node:node /data
USER node
ENV NETROBOT_CONTAINER=1
VOLUME /data
EXPOSE 4310
ENTRYPOINT ["/opt/netrobot/runtime/node", "/opt/netrobot/apps/cli/dist/index.js"]
CMD ["start", "--data", "/data"]
