import { PermissionFlagsBits } from 'discord-api-types/v10';

const REQUIRED_CHANNEL_SEND_PERMISSIONS = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages;

/**
 * Indica que o bot está instalado no servidor mas não tem permissão para ver o
 * canal e enviar mensagens normais nele (Administrator dispensa as permissões).
 *
 * Um payload sem bitfield (`undefined`, `null`, vazio ou não numérico) não
 * comprova falta de permissão e retorna `false`.
 */
export function lacksChannelSendPermission(appPermissions: string | null | undefined): boolean {
    if (typeof appPermissions !== 'string' || appPermissions.trim() === '') {
        return false;
    }

    let permissions: bigint;

    try {
        permissions = BigInt(appPermissions.trim());
    } catch {
        return false;
    }

    if ((permissions & PermissionFlagsBits.Administrator) !== 0n) {
        return false;
    }

    return (permissions & REQUIRED_CHANNEL_SEND_PERMISSIONS) !== REQUIRED_CHANNEL_SEND_PERMISSIONS;
}
