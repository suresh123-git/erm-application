# ERM web app

The frontend for the ERM platform ("Meridian" is a placeholder name). Status: `../docs/f1-status.md`. Decisions: `../docs/decisions-frontend.md`.

```bash
npm install
npm run dev            # http://localhost:5173; /v1 is proxied to ERM_API_URL (default http://localhost:3000)
npm test               # unit, component and accessibility tests, plus contrast checks for both themes
npm run storybook      # the component library
npm run api:types      # regenerate src/api/schema.d.ts after the contract changes (CI checks it with api:check)
```

## Rules for new screens
- Call the API only through `api` from `src/api/client.ts`; it adds the token, If-Match, Idempotency-Key and retries.
- Declare the response shape you rely on in `src/api/models.ts` and a hook in `src/api/queries.ts`.
- Use components from `src/ui/`; colours only from `src/theme/tokens.css`, so both themes keep working.
- Hide what the user can never do with `can()`, disable what they can't do here with `canAt()`; the server still decides.
- All text through `t()` in `src/i18n/en.json`. Render user-typed text as text only.
- Each screen gets loading, empty and error states, and a test that runs `axeViolations`.
