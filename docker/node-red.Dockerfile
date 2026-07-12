FROM nodered/node-red:4.0.9

USER root

WORKDIR /workspace
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY scripts ./scripts

COPY nodered/package.json /data/package.json
RUN cd /data && npm install --omit=dev --no-audit --no-fund
COPY nodered/settings.js /data/settings.js
COPY nodered/flows.json /data/flows.json

RUN mkdir -p /data/bicing-data && chown -R node-red:node-red /data /workspace

USER node-red
WORKDIR /usr/src/node-red
