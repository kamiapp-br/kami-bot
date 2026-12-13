// O `.env` da raiz é o padrão em desenvolvimento e produção; `KAMI_ENV_FILE`
// só muda o caminho quando o operador quiser apontar para outro arquivo.
const arquivoEnv = process.env.KAMI_ENV_FILE || './.env';

module.exports = {
    apps: [
        {
            name: 'kami-bot',
            script: './dist/app.js',
            cwd: __dirname,
            exec_mode: 'fork',
            kill_timeout: 8000,
            node_args: `--env-file-if-exists=${arquivoEnv}`,
            env: {
                NODE_ENV: 'production',
                LD_PRELOAD: '/lib/x86_64-linux-gnu/libjemalloc.so.2'
            }
        }
    ]
};
