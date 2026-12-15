import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { ActivateWalletDto } from './connect';

const valid = {
  given_name: 'Maria-João',
  surname: "D'Almeida Silva",
  date_of_birth: '1990-06-15',
  nif: '123456789',
  address_line1: 'Rua Augusta 100',
  postal_code: '1100-053',
  city: 'Lisboa',
  iban: 'PT50 0002 0123 1234 5678 9015 4',
  resides_in_portugal: true,
  accept_terms: true,
};

/** As propriedades com erro, como o ValidationPipe as recusaria. */
const invalidFields = async (data: Record<string, unknown>) => {
  const errors = await validate(plainToInstance(ActivateWalletDto, data));
  return errors.map((error) => error.property);
};

describe('ActivateWalletDto', () => {
  it('aceita um vendedor que vive em Portugal (nomes com hífen, apóstrofo e acentos)', async () => {
    await expect(invalidFields(valid)).resolves.toEqual([]);
  });

  it('recusa nomes com números ou símbolos', async () => {
    await expect(
      invalidFields({ ...valid, given_name: 'Ana2', surname: '@silva' }),
    ).resolves.toEqual(['given_name', 'surname']);
  });

  it('exige a confirmação de que vive em Portugal', async () => {
    await expect(
      invalidFields({ ...valid, resides_in_portugal: undefined }),
    ).resolves.toEqual(['resides_in_portugal']);
    await expect(
      invalidFields({ ...valid, resides_in_portugal: false }),
    ).resolves.toEqual(['resides_in_portugal']);
  });
});
