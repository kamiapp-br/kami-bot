const { FAILOVER_ORDER, isInstanceRole } = require('../../src/types/instance');

describe('instance priority', () => {
    it('mantém a ordem fixa primary > secondary > backup', () => {
        expect(FAILOVER_ORDER).toEqual(['primary', 'secondary', 'backup']);
    });

    it('reconhece apenas os papéis válidos', () => {
        expect(isInstanceRole('primary')).toBe(true);
        expect(isInstanceRole('secondary')).toBe(true);
        expect(isInstanceRole('backup')).toBe(true);
        expect(isInstanceRole('master')).toBe(false);
        expect(isInstanceRole(undefined)).toBe(false);
    });
});
