const { PermissionFlagsBits } = require('discord-api-types/v10');
const { lacksChannelSendPermission } = require('../../../src/resources/utils/discord-permissions');

const VIEW = PermissionFlagsBits.ViewChannel;
const SEND = PermissionFlagsBits.SendMessages;
const ADMIN = PermissionFlagsBits.Administrator;
const EXTRA = PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.AttachFiles | PermissionFlagsBits.ReadMessageHistory;

describe('lacksChannelSendPermission', () => {
    it.each([
        ['undefined', undefined],
        ['null', null],
        ['string vazia', ''],
        ['apenas espaços', '   '],
        ['não numérico', 'abc'],
        ['valor não string', VIEW]
    ])('payload sem bitfield válido (%s) não comprova falta de permissão', (_label, value) => {
        expect(lacksChannelSendPermission(value)).toBe(false);
    });

    it('mensagem sem permissão alguma falta ViewChannel e SendMessages', () => {
        expect(lacksChannelSendPermission('0')).toBe(true);
    });

    it('apenas ViewChannel falta SendMessages', () => {
        expect(lacksChannelSendPermission(VIEW.toString())).toBe(true);
    });

    it('apenas SendMessages falta ViewChannel', () => {
        expect(lacksChannelSendPermission(SEND.toString())).toBe(true);
    });

    it('ViewChannel + SendMessages está completo', () => {
        expect(lacksChannelSendPermission((VIEW | SEND).toString())).toBe(false);
    });

    it('bits extras irrelevantes não mudam o resultado', () => {
        expect(lacksChannelSendPermission((VIEW | SEND | EXTRA).toString())).toBe(false);
        expect(lacksChannelSendPermission((VIEW | EXTRA).toString())).toBe(true);
    });

    it('Administrator dispensa as permissões de canal', () => {
        expect(lacksChannelSendPermission(ADMIN.toString())).toBe(false);
        expect(lacksChannelSendPermission((ADMIN | VIEW).toString())).toBe(false);
    });

    it('aceita bitfield com espaços nas pontas', () => {
        expect(lacksChannelSendPermission(` ${VIEW} `)).toBe(true);
        expect(lacksChannelSendPermission(` ${VIEW | SEND} `)).toBe(false);
    });
});
