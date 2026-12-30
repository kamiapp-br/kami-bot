// Testes unitários de sheet-editability (lógica pura de bloqueio de escrita).
const { getEditBlock, isSpecialAttribute } = require('../../src/resources/utils/sheet-editability');
const { Attribute_Type, Section_Type } = require('../../src/types/enums');

const sheetWith = (sections) => ({
    id: 10,
    user_id: 1,
    sheet_name: 'Test Sheet',
    attributes: { sections }
});

const standardSection = (attributes = []) => ({
    name: 'Std',
    position: 0,
    type: Section_Type.STANDARD,
    attributes
});

describe('isSpecialAttribute', () => {
    it('marca status, tabela e macro como somente site', () => {
        expect(isSpecialAttribute({ type: 5 })).toBe(true);
        expect(isSpecialAttribute({ type: 6 })).toBe(true);
        expect(isSpecialAttribute({ type: 7 })).toBe(true);
        expect(isSpecialAttribute({ type: Attribute_Type.STATUS })).toBe(true);
        expect(isSpecialAttribute({ type: Attribute_Type.TABLE })).toBe(true);
        expect(isSpecialAttribute({ type: Attribute_Type.MACRO_REF })).toBe(true);
    });

    it('não bloqueia atributos comuns (0 a 4)', () => {
        for (const type of [0, 1, 2, 3, 4]) {
            expect(isSpecialAttribute({ type })).toBe(false);
        }

        for (const type of [
            Attribute_Type.TEXT,
            Attribute_Type.NUMBER,
            Attribute_Type.IMAGE,
            Attribute_Type.LIST,
            Attribute_Type.BAR
        ]) {
            expect(isSpecialAttribute({ type })).toBe(false);
        }
    });
});

describe('getEditBlock', () => {
    it('bloqueia seção Macro como special-section', () => {
        const sheet = sheetWith([
            {
                name: 'Macros',
                position: 0,
                type: Section_Type.MACRO,
                attributes: [{ name: 'Macro', type: Attribute_Type.MACRO_REF, value: { macroId: 1 }, position: 0 }]
            }
        ]);

        expect(getEditBlock(sheet, 'Macros')).toEqual({ blocked: true, reason: 'special-section' });
    });

    it('bloqueia atributo MACRO_REF em seção padrão como special-attribute', () => {
        const sheet = sheetWith([
            standardSection([
                { name: 'Macro', type: Attribute_Type.MACRO_REF, value: { macroId: 1 }, position: 0 }
            ])
        ]);

        expect(getEditBlock(sheet, 'Std', 'Macro')).toEqual({ blocked: true, reason: 'special-attribute' });
    });

    it('não bloqueia atributo comum nem seção/atributo inexistente', () => {
        const sheet = sheetWith([
            standardSection([{ name: 'Força', type: Attribute_Type.TEXT, value: '10', position: 0 }])
        ]);

        expect(getEditBlock(sheet, 'Std', 'Força')).toEqual({ blocked: false });
        expect(getEditBlock(sheet, 'Nova')).toEqual({ blocked: false });
        expect(getEditBlock(sheet, 'Std', 'Novo')).toEqual({ blocked: false });
    });
});
