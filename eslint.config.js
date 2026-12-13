// ESLint config. The "safety" rules are the important part: they make it a lint error for app code
// to call any API that deletes, moves, renames, truncates or overwrites files, or to bind such
// Win32 functions. test/safety.test.ts repeats these checks on the source and on the built bundle.
import tseslint from 'typescript-eslint'
import vue from 'eslint-plugin-vue'

// Identifiers that remove or move files. Banned everywhere in src/.
const REMOVAL = [
  'unlink', 'unlinkSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'rename', 'renameSync',
  'truncate', 'truncateSync', 'ftruncate', 'ftruncateSync', 'copyFile', 'copyFileSync', 'cp', 'cpSync',
  'trashItem', 'openPath', 'moveItemToTrash', 'utimes', 'utimesSync', 'lutimes', 'lutimesSync',
  'chmod', 'chmodSync', 'chown', 'chownSync',
]
// Identifiers that create or write files. Allowed only in the few modules that need them.
const WRITING = [
  'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream',
  'link', 'linkSync', 'symlink', 'symlinkSync', 'mkdir', 'mkdirSync',
]
const WIN32_WRITE = /DeleteFile|MoveFile|RemoveDirectory|SetFileTime|SetFileAttributes|SetEndOfFile|WriteFile|ReplaceFile|CopyFile|CreateHardLink/

const ident = (names) => ({
  selector: `Identifier[name=/^(${names.join('|')})$/]`,
  message: 'age-scan must never delete, move or overwrite files. This API is banned (see eslint.config.js).',
})
const win32 = {
  selector: `Literal[value=${WIN32_WRITE}]`,
  message: 'Binding Win32 functions that modify files is banned.',
}
const writing = (names) => ({
  selector: `Identifier[name=/^(${names.join('|')})$/]`,
  message: 'Writing files is only allowed in src/main/index.ts (exports, thumbnails), src/main/basket/basket.ts (staging) and the CLI.',
})

export default [
  { ignores: ['out/**', 'dist/**', 'node_modules/**'] },
  ...tseslint.configs.recommended,
  ...vue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    rules: {
      'vue/multi-word-component-names': 'off',
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': 'off',
      'vue/html-closing-bracket-newline': 'off',
      'vue/multiline-html-element-content-newline': 'off',
      'vue/html-indent': 'off',
      'vue/attributes-order': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // ---- safety rules for application code ----
  {
    files: ['src/**/*.ts', 'src/**/*.vue'],
    rules: {
      'no-restricted-syntax': ['error', ident(REMOVAL), win32, writing(WRITING)],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'child_process', message: 'Only src/main/enrich/registry.ts and src/main/dupes/ffmpeg.ts may spawn processes.' },
            { name: 'node:child_process', message: 'Only src/main/enrich/registry.ts and src/main/dupes/ffmpeg.ts may spawn processes.' },
            { name: 'fs-extra', message: 'Not allowed.' },
            { name: 'rimraf', message: 'Not allowed.' },
            { name: 'trash', message: 'Not allowed.' },
            { name: 'del', message: 'Not allowed.' },
          ],
        },
      ],
    },
  },
  {
    // the two whitelisted process launchers (reg query; ffmpeg writing to a pipe only)
    files: ['src/main/enrich/registry.ts', 'src/main/dupes/ffmpeg.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // modules allowed to create files/folders: app data + exports, archive staging hardlinks, CLI db folder
    files: ['src/main/index.ts', 'src/main/basket/basket.ts', 'src/cli/scan.ts'],
    rules: { 'no-restricted-syntax': ['error', ident(REMOVAL), win32] },
  },
]
