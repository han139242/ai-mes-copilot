FROM eclipse-temurin:21-jre AS backend
RUN mkdir -p /opt/mes /srv/mes/uploads /srv/mes/temp /srv/mes/logs && chown -R 10001:10001 /opt/mes /srv/mes
COPY --chown=10001:10001 ems.jar /opt/mes/ems.jar
USER 10001:10001
WORKDIR /opt/mes
EXPOSE 8088
ENTRYPOINT ["java", "-jar", "/opt/mes/ems.jar"]

FROM nginx:1.28-alpine AS web
RUN rm -f /etc/nginx/conf.d/default.conf && rm -rf /usr/share/nginx/html/*
COPY gateway.conf.template /etc/nginx/templates/default.conf.template
COPY proxy-headers.conf /etc/nginx/mes-proxy-headers.conf
COPY dify.conf.template /etc/nginx/templates/dify.inc.template
COPY dist/ /usr/share/nginx/html/
EXPOSE 8080 8081
