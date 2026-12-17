export function metaIdentifiers(input) {
  const {fbc, fbp} = input ?? {};
  return {
    fbc: typeof fbc === 'string' && /^fb\.\d+\.\d{13}\.[\w-]{1,200}$/.test(fbc) ? fbc : null,
    fbp: typeof fbp === 'string' && /^fb\.\d+\.\d{13}\.\d{1,25}$/.test(fbp) ? fbp : null,
  };
}
