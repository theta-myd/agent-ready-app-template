# Multi-arch wrapper for Swagger Petstore v3.
#
# The upstream `swaggerapi/petstore3` image is published for `linux/amd64` only
# (Alpine + OpenJDK 8), which hangs under QEMU x86_64 emulation on arm64 hosts
# (including Apple Silicon). Because the Petstore server artifacts are pure Java
# bytecode and YAML, this Dockerfile copies them from the digest-pinned upstream
# image onto a digest-pinned multi-arch `eclipse-temurin:11-jre` base so the
# container runs natively on both `linux/amd64` and `linux/arm64`.
ARG PETSTORE_PLATFORM=linux/amd64
FROM --platform=${PETSTORE_PLATFORM} swaggerapi/petstore3@sha256:7013040e865d642be5ddafd113116710acdb16addb0c4c59d29f0a6d68d2aa93 AS petstore-war

FROM eclipse-temurin:11-jre@sha256:a298638ba3974f939a06d284ead417880777f2875a2fe510d0c71727b6bc847c
WORKDIR /swagger-petstore
COPY --from=petstore-war --chown=65534:65534 \
  /swagger-petstore/jetty-runner.jar \
  /swagger-petstore/server.war \
  /swagger-petstore/openapi.yaml \
  /swagger-petstore/inflector.yaml \
  ./
USER 65534:65534
EXPOSE 8080
CMD ["java", "-jar", "-DswaggerUrl=openapi.yaml", "/swagger-petstore/jetty-runner.jar", "/swagger-petstore/server.war"]
