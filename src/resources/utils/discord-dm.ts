import { Routes } from 'discord-api-types/v10';
import rest from '../../configs/rest';
import logger from '../../configs/logger';

/**
 * Envia uma mensagem direta best-effort para um usuário do Discord.
 * Nunca lança: retorna `false` quando não há destinatário ou o envio falha.
 */
export async function sendDirectMessage(
    discordUserId: string | null | undefined,
    payload: Message_Data
): Promise<boolean> {
    if (!discordUserId) {
        return false;
    }

    try {
        const dmChannel = (await rest.post(Routes.userChannels(), {
            body: { recipient_id: discordUserId },
            headers: {
                'Content-Type': 'application/json'
            }
        })) as { id?: string };
        const dmChannelId = dmChannel?.id;

        if (!dmChannelId) {
            logger.warn('Discord DM channel response did not include an id', {
                event: 'discord.dm.failed'
            });

            return false;
        }

        await rest.post(Routes.channelMessages(dmChannelId), {
            body: payload,
            headers: {
                'Content-Type': 'application/json'
            }
        });

        return true;
    } catch (err) {
        logger.warn(err, { event: 'discord.dm.failed' });

        return false;
    }
}
