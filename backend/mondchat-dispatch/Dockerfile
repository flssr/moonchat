FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /workspace

COPY backend/pom.xml pom.xml
COPY backend/mondchat-common/pom.xml mondchat-common/pom.xml
COPY backend/mondchat-dispatch/pom.xml mondchat-dispatch/pom.xml
COPY backend/mondchat-biz/pom.xml mondchat-biz/pom.xml
RUN mvn -B -pl mondchat-dispatch -am dependency:go-offline

COPY backend/mondchat-common/src mondchat-common/src
COPY backend/mondchat-dispatch/src mondchat-dispatch/src
RUN mvn -B -pl mondchat-dispatch -am package -DskipTests

RUN java -Djarmode=tools -jar mondchat-dispatch/target/mondchat-dispatch-*.jar extract --layers --destination /workspace/extracted \
    && mv /workspace/extracted/application/mondchat-dispatch-*.jar /workspace/extracted/application/app.jar

FROM eclipse-temurin:21-jre-alpine
WORKDIR /opt/mondchat

RUN adduser -D -u 10001 mondchat \
    && mkdir -p /opt/mondchat/logs \
    && chown -R 10001:10001 /opt/mondchat

COPY --from=build /workspace/extracted/dependencies/ ./
COPY --from=build /workspace/extracted/snapshot-dependencies/ ./
COPY --from=build /workspace/extracted/application/ ./

USER mondchat
EXPOSE 10510 10511
ENTRYPOINT ["java", "-jar", "/opt/mondchat/app.jar"]
