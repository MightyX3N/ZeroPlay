# syntax=docker/dockerfile:1
# ZeroPlay server: the Xbox (or capture card) stream, controllers and profiles.
# The ZeroPlay app is served to browsers from here too.

FROM rust:1-bookworm AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p zeroplay-server

FROM debian:trixie-slim
ARG TARGETARCH
# GStreamer encodes a capture card's picture: on the graphics chip through
# VA-API (the "va" plugin), or on the processor with x264. Intel's full driver
# (with the encoding parts) is in Debian's non-free section.
RUN sed -i 's/^Components: main$/Components: main non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav \
      gstreamer1.0-alsa mesa-va-drivers \
 && if [ "${TARGETARCH:-amd64}" = "amd64" ]; then apt-get install -y --no-install-recommends intel-media-va-driver-non-free; fi \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /src/target/release/zeroplay-server /usr/local/bin/zeroplay-server
# The ZeroPlay app built for browsers (`flutter build web` in client/ first; the Docker workflow does it).
COPY client/build/web /usr/share/zeroplay/web
# The apps of the same release (Android, Windows, Linux): offered at /download, and the apps
# update themselves from here. The Docker workflow puts the release's files in client/build/apps
# (an empty folder is fine: the server then offers none).
COPY client/build/apps /usr/share/zeroplay/apps

ENV ZEROPLAY_DATA=/data \
    ZEROPLAY_WEB=/usr/share/zeroplay/web \
    ZEROPLAY_APPS=/usr/share/zeroplay/apps \
    ZEROPLAY_HTTP=0.0.0.0:8080 \
    ZEROPLAY_RTC_PORTS=50000-50009
VOLUME /data
EXPOSE 8080/tcp 50000-50009/udp 7377/udp
ENTRYPOINT ["/usr/local/bin/zeroplay-server"]
