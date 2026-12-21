FROM docker.io/linuxserver/chromium@sha256:9a0ba085234aa7e61d614f4dbe3e2b1be23e3a05160bff7b8eb0b1013436200b
COPY selkies/fixture.html /opt/hive-synthetic/index.html
ENV CHROME_CLI="--kiosk file:///opt/hive-synthetic/index.html" \
    START_DOCKER=false AUTO_GPU=false DISABLE_IPV6=true \
    HARDEN_DESKTOP=true HARDEN_OPENBOX=true PELORUS=false \
    SELKIES_MODE=websockets SELKIES_ENABLE_DUAL_MODE=false \
    SELKIES_ENABLE_SHARING=false SELKIES_ENABLE_SHARED=false \
    SELKIES_FILE_TRANSFERS=none SELKIES_ENABLE_CLIPBOARD=false|locked \
    SELKIES_COMMAND_ENABLED=false|locked SELKIES_PRINTING_ENABLED=false \
    NO_WEBCAM=true NO_GAMEPAD=true SELKIES_APP_LOGS=false
