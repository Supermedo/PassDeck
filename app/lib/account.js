'use strict';
// The Microsoft account the download engine uses. It is separate from the one for cloud games.

/** Who is signed in now: {stored, username, player}. The engine answers with it; its last snapshot may be older. */
const current = (engine) => engine.request('account-refresh');

/** Opens Microsoft's sign-in. With an account saved it repeats the sign-in, which only the same account can do;
 *  installed games and the saved account stay as they are, also if the player cancels. */
async function signIn(engine) {
  const { stored } = await current(engine);
  return engine.request('login', ...(stored === true ? [{ reauthenticate: true }] : []));
}

/** The engine wants to be told who is signed out, and refuses if that is not who is signed in. */
async function signOut(engine) {
  const { stored, username, player } = await current(engine);
  if (stored !== true && !player) return undefined; // already signed out
  return engine.request('logout', stored === true ? username : null, player || null);
}

/** Signed in, but Microsoft did not confirm the licences: most often it wants the player to sign in once more. */
const unconfirmed = (error) => !!error && error.code === 'LIBRARY_UNAVAILABLE';

module.exports = { signIn, signOut, unconfirmed };
