# KrishiHaat Server

Backend API foundation for KrishiHaat — a farm-to-home harvest pre-order platform.

## Stack

- Node.js 22+
- Express.js 5 + TypeScript (strict, ESM)
- MongoDB + Mongoose
- BetterAuth + MongoDB adapter
- Zod, Pino, Helmet, CORS, express-rate-limit, Multer, Google GenAI

## Getting started

```bash
cp .env.example .env   # then fill in the values
npm install
npm run dev
```

## Scripts

| Script          | Description                     |
| --------------- | ------------------------------- |
| `npm run dev`    | Start dev server (tsx watch)    |
| `npm run build`  | Compile TypeScript to `dist/`   |
| `npm start`      | Run the compiled server         |
| `npm run typecheck` | Type-check without emitting  |
| `npm run lint`   | Run ESLint                      |
| `npm run format` | Format with Prettier            |
| `npm test`       | Run Vitest tests                |

## Health check

`GET http://localhost:5000/health`

```json
{
  "success": true,
  "message": "KrishiHaat API is running"
}
```

The port defaults to `5000` and can be overridden with `PORT`. The allowed frontend origin is read from `CLIENT_URL` (default `http://localhost:3000`).
