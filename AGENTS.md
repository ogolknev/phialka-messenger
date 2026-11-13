# Работа в репозитории

Разработку веди в ветке `monorepo`. Ветка `main` хранит legacy-версию.
Отвечай кратко и по-русски. Если видишь проблему в предложенном решении, объясни её на фактах и предложи вариант.

## Структура

- `apps/web` — клиент на Vue 3, TypeScript, Pinia и Vite. Размещай изменения в существующих слоях `src`: `app`, `pages`, `widgets`, `features`, `entities`, `shared`.
- `apps/server` — API на Bun и Hono. Точка входа — `src/index.ts`.
- `packages/shared` — общие типы клиента и сервера.

[Как писать и запускать тесты](docs/testing.md)

## Команды из корня

- `pnpm install` — установить зависимости. Для прокси API задай `VITE_API_BASE_URL` в `apps/web/.env.local` по образцу `apps/web/.env.example`.
- `pnpm dev` — запустить клиент и сервер. По отдельности — `pnpm --dir apps/web dev` и `pnpm dev:server`.
- `pnpm build` — проверить типы и собрать клиент.
