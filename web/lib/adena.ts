// Minimal typings + helpers for the Adena wallet browser extension.
// Adena injects `window.Adena` with Enable/GetAccount/DoContract.

export interface AdenaAccount {
  address: string;
  chainId: string;
  accountNumber?: string;
  sequence?: string;
}

interface AdenaProvider {
  Enable: () => Promise<unknown>;
  GetAccount: () => Promise<AdenaAccount>;
  DoContract: (req: {
    type: "/vm.m_call";
    value: {
      caller: string;
      send: string;
      pkg_path: string;
      func: string;
      args: string[];
    };
  }) => Promise<unknown>;
}

declare global {
  interface Window {
    Adena?: AdenaProvider;
  }
}

export function adenaAvailable(): boolean {
  return typeof window !== "undefined" && !!window.Adena;
}

export async function adenaConnect(): Promise<AdenaAccount> {
  if (!window.Adena) throw new Error("Adena wallet is not installed");
  await window.Adena.Enable();
  return window.Adena.GetAccount();
}

export async function adenaCall(
  account: AdenaAccount,
  pkgPath: string,
  func: string,
  args: string[],
  send = "",
): Promise<void> {
  if (!window.Adena) throw new Error("Adena wallet is not installed");
  await window.Adena.DoContract({
    type: "/vm.m_call",
    value: { caller: account.address, send, pkg_path: pkgPath, func, args },
  });
}
