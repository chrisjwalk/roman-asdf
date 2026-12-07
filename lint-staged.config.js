/** @type {import('lint-staged').Config} */
export default {
  '*.{ts,tsx,js,mjs,json,md}': ['prettier --write'],
  '*.{ts,tsx}': ['eslint --fix'],
};
