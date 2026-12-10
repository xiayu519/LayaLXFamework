/** 字符串存储契约。缺失键返回 null，已保存的空串仍是数据。 */
export interface StorageDriver {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}
