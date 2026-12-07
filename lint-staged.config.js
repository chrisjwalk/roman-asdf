/** @type {import('lint-staged').Config} */
export default {
  '*.{ts,js,mjs,json,md}': ['prettier --write'],
  '*.ts': ['eslint --fix'],
};
