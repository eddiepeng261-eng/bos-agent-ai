import type { AvailableModel } from "../../shared/auth-types";

type CatalogOperation = {
  ready(): Promise<boolean>;
  read(): Promise<AvailableModel[]>;
  epoch(): number | undefined;
  save(models: AvailableModel[]): Promise<void>;
};

/** Discovery may outlive logout. Validate identity and requested legacy rows before committing. */
export async function refreshOAuthModelCatalog(operation: CatalogOperation, required?: readonly string[]): Promise<AvailableModel[]> {
  const epoch = operation.epoch();
  if (!await operation.ready()) throw new Error("请先完成账户授权。");
  const models = await operation.read();
  if (epoch !== operation.epoch()) throw new Error("OAuth 账号已变化，请重新读取模型目录。");
  if (required?.some(id => !models.some(model => model.id === id && model.capabilities)))
    throw new Error("账号模型目录未完整返回能力，请在模型设置中刷新目录。");
  await operation.save(models);
  return models;
}
