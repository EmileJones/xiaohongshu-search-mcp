import { XiaohongshuError } from "../../../error/index.js";

export { remainingTime } from "../../../error/index.js";

export async function beforeDeadline<T>(
  deadline: number, work: () => Promise<T>, onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const failure = new XiaohongshuError("timeout", "小红书网页操作超时。");
  let expired = false;
  const expire = () => {
    if (!expired) {
      expired = true;
      onTimeout?.();
    }
    return failure;
  };
  try {
    const wait = deadline - Date.now();
    if (wait <= 0) throw expire();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(expire()), Math.ceil(wait));
    });
    const check = () => {
      if (Date.now() >= deadline) throw expire();
    };
    const action = Promise.resolve().then(() => {
      check();
      return work();
    });
    try {
      const result = await Promise.race([timeout, action]);
      check();
      return result;
    } catch (error) {
      check();
      throw error;
    }
  } finally {
    clearTimeout(timer);
  }
}
