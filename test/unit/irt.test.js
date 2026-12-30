jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const {
    isIrtAccessError,
    isPermanentIrtError
} = require('../../src/resources/utils/irt');

describe('classificação de erros do IRT', () => {
    it.each([
        ['50001 numérico', { code: 50001 }],
        ['50013 numérico', { code: 50013 }],
        ['50001 string', { code: '50001' }],
        ['50013 string', { code: '50013' }],
        ['rawError.code 50013', { rawError: { code: 50013 } }],
        ['rawError.code string 50001', { rawError: { code: '50001' } }]
    ])('isIrtAccessError reconhece %s', (_label, error) => {
        expect(isIrtAccessError(error)).toBe(true);
    });

    it.each([
        ['Unknown Message 10008', { code: 10008 }],
        ['Unknown Channel 10003', { code: 10003 }],
        ['status 403 sem código', { status: 403 }],
        ['erro genérico', new Error('boom')],
        ['null', null],
        ['string solta', 'Missing Access'],
        ['código não numérico', { code: 'abc' }]
    ])('isIrtAccessError rejeita %s', (_label, error) => {
        expect(isIrtAccessError(error)).toBe(false);
    });

    it('isPermanentIrtError inclui 50013 e os demais códigos de mensagem/canal inexistentes', () => {
        expect(isPermanentIrtError({ code: 50013 })).toBe(true);
        expect(isPermanentIrtError({ rawError: { code: 50013 } })).toBe(true);
        expect(isPermanentIrtError({ rawError: { code: '50013' } })).toBe(true);
        expect(isPermanentIrtError({ code: '50001' })).toBe(true);
        expect(isPermanentIrtError({ code: 10008 })).toBe(true);
        expect(isPermanentIrtError({ code: 10003 })).toBe(true);
    });

    it('isPermanentIrtError mantém 403/404 e deixa 400/50035/50007 de fora', () => {
        expect(isPermanentIrtError({ status: 403 })).toBe(true);
        expect(isPermanentIrtError({ status: 404 })).toBe(true);
        expect(isPermanentIrtError({ status: 400, code: 50035 })).toBe(false);
        expect(isPermanentIrtError({ code: 50007 })).toBe(false);
        expect(isPermanentIrtError(new Error('transitório'))).toBe(false);
    });
});
