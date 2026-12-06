// @vitest-environment jsdom
import '../setupIndexedDB';
import { afterEach, expect, it } from 'vitest';
import {
  addOrUpdateVaultSecret, deleteVaultSecret, getOrCreateMcpToken, getVaultSecrets, lockVault,
  MCP_AUTH_KEY, replaceSecretsInSql, resetVault, setupVaultPin, unlockVault,
} from '../../src/utils/vaultStorage';

afterEach(async () => { await resetVault(); });

it('stores a reusable 256-bit bearer in the protected Vault and excludes it from SQL expansion', async () => {
  await expect(getOrCreateMcpToken()).rejects.toThrow('MCP_VAULT_LOCKED');
  await setupVaultPin('1234');
  const first = await getOrCreateMcpToken();
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  expect(getVaultSecrets()).toContainEqual({ name: MCP_AUTH_KEY, value: first });
  await addOrUpdateVaultSecret('db_secret', 'ordinary-value');
  const input = `SELECT '{{${MCP_AUTH_KEY}}}', '{{db_secret}}'`;
  expect(replaceSecretsInSql(input)).toBe(`SELECT '{{${MCP_AUTH_KEY}}}', 'ordinary-value'`);
  lockVault();
  await expect(getOrCreateMcpToken()).rejects.toThrow('MCP_VAULT_LOCKED');
  expect(await unlockVault('1234')).toBe(true);
  expect(await getOrCreateMcpToken()).toBe(first);
  await deleteVaultSecret(MCP_AUTH_KEY);
  expect(await getOrCreateMcpToken()).not.toBe(first);
});

it('preserves pre-existing user secrets across MCP token creation, lock and token regeneration', async () => {
  await setupVaultPin('1234');
  await addOrUpdateVaultSecret('existing_db', 'existing-value');
  const first = await getOrCreateMcpToken();
  expect(replaceSecretsInSql("SELECT '{{existing_db}}'")).toBe("SELECT 'existing-value'");
  lockVault();
  expect(await unlockVault('1234')).toBe(true);
  expect(await getOrCreateMcpToken()).toBe(first);
  await deleteVaultSecret(MCP_AUTH_KEY);
  const second = await getOrCreateMcpToken();
  expect(second).not.toBe(first);
  lockVault();
  expect(await unlockVault('1234')).toBe(true);
  expect(getVaultSecrets()).toContainEqual({ name: 'existing_db', value: 'existing-value' });
  expect(await getOrCreateMcpToken()).toBe(second);
});
