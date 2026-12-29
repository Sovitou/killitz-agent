# Killitz Agent with a Chrome of its own, for servers and cloud agents. Build it from the skill's folder:
#   docker build -t killitz-agent .
#   docker run --rm -v "$PWD/.killitz:/work/.killitz" -v killitz-home:/home/node/.killitz killitz-agent scan https://app.example.com
FROM node:22-alpine
RUN apk add --no-cache chromium font-noto ttf-freefont
COPY . /skill
WORKDIR /work
# Containers don't let Chrome start its own sandbox. The container is the wall here, so run nothing else in it.
ENV KILLITZ_NO_SANDBOX=1
RUN mkdir -p /home/node/.killitz /work/.killitz && chown -R node:node /home/node /work
USER node
ENTRYPOINT ["node", "/skill/scripts/agent.mjs"]
