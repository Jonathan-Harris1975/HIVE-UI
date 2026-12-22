FROM docker.io/linuxserver/chromium@sha256:9a0ba085234aa7e61d614f4dbe3e2b1be23e3a05160bff7b8eb0b1013436200b
COPY selkies/fixture.html /opt/hive-synthetic/index.html
COPY --chmod=0555 cloudflare-selkies/start.sh cloudflare-selkies/start-chromium.sh /opt/hive-synthetic/
ENV HOME=/tmp/hive-synthetic-home USER=fixture \
    SELKIES_WAYLAND=true SELKIES_WM=true SELKIES_DESKTOP=false \
    SELKIES_MODE=websockets SELKIES_ENABLE_DUAL_MODE=false \
    SELKIES_ENABLE_SHARING=false SELKIES_ENABLE_SHARED=false \
    SELKIES_FILE_TRANSFERS=none SELKIES_ENABLE_CLIPBOARD=false|locked \
    SELKIES_COMMAND_ENABLED=false|locked SELKIES_PRINTING_ENABLED=false \
    SELKIES_WEBCAM_ENABLED=false|locked SELKIES_GAMEPAD_ENABLED=false|locked \
    SELKIES_WM_MENUS=false SELKIES_SESSION_SWITCH=false \
    SELKIES_UI_SIDEBAR_SHOW_APPS=false SELKIES_UI_SIDEBAR_SHOW_FILES=false \
    SELKIES_FRAME_ANCESTORS="'none'"
USER 1000:1000
ENTRYPOINT ["/opt/hive-synthetic/start.sh"]
