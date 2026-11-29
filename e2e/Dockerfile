# Playwright (Chromium/WebKit with GStreamer codecs) + Google Chrome (proprietary codecs: H.264/AAC)
FROM mcr.microsoft.com/playwright:v1.49.1-noble
WORKDIR /e2e
RUN npx -y playwright@1.49.1 install --with-deps chrome
COPY package.json ./
RUN npm install --no-audit --no-fund --loglevel=error
COPY . .
ENV SCREENSHOT_DIR=/e2e/screenshots
CMD ["sh", "-c", "npx playwright test && node lighthouse/run.mjs"]
