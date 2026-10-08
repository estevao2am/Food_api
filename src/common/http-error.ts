/**
 * Corpo de erro com um código estável que os clientes (app do estafeta, web) podem testar,
 * além da mensagem em português para mostrar ao utilizador.
 *
 * Exemplo: throw new ConflictException(errorBody('email_taken', 'Já existe uma conta com este email.'))
 */
export const errorBody = (code: string, message: string) => ({ code, message });
