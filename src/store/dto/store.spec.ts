import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateStoreDto } from './store';

/** As propriedades com erro, como o ValidationPipe as recusaria. */
const invalidFields = async (data: Record<string, unknown>) => {
  const errors = await validate(plainToInstance(UpdateStoreDto, data));
  return errors.map((error) => error.property);
};

describe('UpdateStoreDto: o telefone da loja', () => {
  it('aceita espaços, hífenes e o indicativo, e fica só com os algarismos', async () => {
    const dto = plainToInstance(UpdateStoreDto, {
      phone: '+351 912-345-678',
    });
    expect(dto.phone).toBe('+351912345678');
    await expect(validate(dto)).resolves.toEqual([]);
  });

  it('aceita texto vazio (apaga o contacto)', async () => {
    await expect(invalidFields({ phone: '' })).resolves.toEqual([]);
  });

  it('recusa o que não é um telefone', async () => {
    await expect(invalidFields({ phone: '12345' })).resolves.toEqual(['phone']);
    await expect(invalidFields({ phone: 'liga-me' })).resolves.toEqual([
      'phone',
    ]);
  });
});
