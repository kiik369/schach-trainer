import { defineConfig } from 'vite';

// base './' sorgt dafür, dass die Seite auch unter
// https://<name>.github.io/<repo>/ funktioniert.
export default defineConfig({
  base: './',
});
