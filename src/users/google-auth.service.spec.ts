import { decodeJwtPayload, profileFromClaims } from './google-auth.service';

const CLIENT_ID = 'web-client.apps.googleusercontent.com';
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const validClaims = {
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  sub: '1234567890',
  email: 'ana.silva@gmail.com',
  email_verified: true,
  given_name: 'Ana',
  family_name: 'Silva',
  name: 'Ana Silva',
  picture: 'https://lh3.googleusercontent.com/a/foto',
  exp: NOW / 1000 + 3600,
};

const jwt = (payload: object) =>
  `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.assinatura`;

describe('decodeJwtPayload', () => {
  it('lê o payload', () => {
    expect(decodeJwtPayload(jwt({ sub: 'x' }))).toEqual({ sub: 'x' });
  });

  it.each(['', 'sem-pontos', 'a.###.c', jwt([1, 2])])(
    'devolve null para "%s"',
    (token) => {
      expect(decodeJwtPayload(token)).toBeNull();
    },
  );
});

describe('profileFromClaims', () => {
  it('aceita um id_token válido e devolve o perfil', () => {
    expect(profileFromClaims(validClaims, CLIENT_ID, NOW)).toEqual({
      profile: {
        sub: '1234567890',
        email: 'ana.silva@gmail.com',
        first_name: 'Ana',
        last_name: 'Silva',
        avatar_url: 'https://lh3.googleusercontent.com/a/foto',
      },
    });
  });

  it('aceita o emissor sem https', () => {
    const result = profileFromClaims(
      { ...validClaims, iss: 'accounts.google.com' },
      CLIENT_ID,
      NOW,
    );
    expect('profile' in result).toBe(true);
  });

  it.each([
    ['outro emissor', { iss: 'https://evil.example.com' }],
    ['outra app', { aud: 'outra-app.apps.googleusercontent.com' }],
    ['expirado', { exp: NOW / 1000 - 1 }],
    ['sem exp', { exp: undefined }],
    ['sem sub', { sub: '' }],
    ['sem e-mail', { email: undefined }],
  ])('recusa: %s', (_label, patch) => {
    expect(
      profileFromClaims({ ...validClaims, ...patch }, CLIENT_ID, NOW),
    ).toEqual({ error: 'invalid_token' });
  });

  it('recusa um e-mail que a Google não confirmou', () => {
    expect(
      profileFromClaims(
        { ...validClaims, email_verified: false },
        CLIENT_ID,
        NOW,
      ),
    ).toEqual({ error: 'email_unverified' });
  });

  it('sem nome próprio usa o nome completo, e sem nome nenhum o início do e-mail', () => {
    const { given_name, family_name, ...rest } = validClaims;
    void given_name;
    void family_name;
    expect(profileFromClaims(rest, CLIENT_ID, NOW)).toMatchObject({
      profile: { first_name: 'Ana Silva', last_name: null },
    });

    const { name, ...noName } = rest;
    void name;
    expect(profileFromClaims(noName, CLIENT_ID, NOW)).toMatchObject({
      profile: { first_name: 'ana.silva' },
    });
  });
});
