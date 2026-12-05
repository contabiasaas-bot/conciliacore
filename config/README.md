# Pasta de Configuração Fixa (`config/`)

Coloque o seu arquivo `config.js` dentro desta pasta (`config/config.js`) usando o modelo `config.example.js`:

```js
window.APP_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: ""
};
```

- O servidor lê automaticamente `config/config.js` sempre que iniciar ou responder às APIs.
- Esta pasta fica isolada no `.gitignore` e bloqueada contra acesso direto por HTTP, evitando que atualizações no código apaguem suas chaves ou que precisem ser digitadas novamente.
- As credenciais bancárias (`.crt`, `.key`, `api_key`, `client_id`, `client_secret`) ficam salvas automaticamente na pasta `data/` e vinculadas ao seu usuário.
