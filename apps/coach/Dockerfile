# Coach container (Phase 6 task 5). Build from apps/coach: docker build -t bugswarm-coach .
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY src/Coach.csproj src/
RUN dotnet restore src/Coach.csproj
COPY src/ src/
RUN dotnet publish src/Coach.csproj -c Release -o /out --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /out .
ENV COACH_PORT=8080 DOTNET_CLI_TELEMETRY_OPTOUT=1
EXPOSE 8080
USER app
ENTRYPOINT ["dotnet", "BugSwarm.Coach.dll"]
