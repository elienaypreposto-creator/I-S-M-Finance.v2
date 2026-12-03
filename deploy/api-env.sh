#!/bin/sh
# Monta DATABASE_URL e REDIS_URL da API a partir das senhas, para ambientes em que uma
# variável não pode citar outra (Kubernetes da produção). Formato:
#   DATABASE_URL=postgresql://ism_app:${ISM_APP_PASSWORD}@fin-db:${DB_PORT}/fin_dados
#   REDIS_URL=redis://:${REDIS_PASSWORD}@fin-redis:6379
# Se a URL já vier pronta (TST/HML pelo docker-compose), fica como está. Se vier vazia ou com
# "${...}" sem trocar, é montada aqui. Host, porta e banco mudam por DB_HOST, DB_PORT, DB_NAME,
# REDIS_HOST e REDIS_PORT.
#
# Na imagem é o ENTRYPOINT da API. Para comandos avulsos no container (seed-admin, migrate):
#   sh -c '. /usr/local/bin/api-env.sh && cd lib/db && ...'

precisa_montar() {
    case "$1" in
        "" | *'${'*) return 0 ;;
        *) return 1 ;;
    esac
}

if precisa_montar "${DATABASE_URL:-}" && [ -n "${ISM_APP_PASSWORD:-}" ]; then
    DATABASE_URL="postgresql://ism_app:${ISM_APP_PASSWORD}@${DB_HOST:-fin-db}:${DB_PORT:-5432}/${DB_NAME:-fin_dados}"
    export DATABASE_URL
fi

if precisa_montar "${REDIS_URL:-}" && [ -n "${REDIS_PASSWORD:-}" ]; then
    REDIS_URL="redis://:${REDIS_PASSWORD}@${REDIS_HOST:-fin-redis}:${REDIS_PORT:-6379}"
    export REDIS_URL
fi

if [ "$#" -gt 0 ]; then
    exec "$@"
fi
