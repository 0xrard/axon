// Helpers for the Adena wallet browser extension, written against the
// official provider API (onbloc/adena-wallet, packages/adena-extension
// src/inject.ts + src/inject/types):
//
//   - the extension injects `window.adena` (all lowercase)
//   - connect:  adena.AddEstablish(siteName) -> AdenaResponse;
//               success is status === "success" or type ===
//               "ALREADY_CONNECTED"
//   - account:  adena.GetAccount() -> AdenaResponse<{ address, chainId }>
//               (the payload lives under `.data`)
//   - contract: adena.DoContract({ messages: [ { type: "/vm.m_call",
//               value: {...} } ] }) -> AdenaResponse; the promise
//               RESOLVES even on user rejection / failure, so callers
//               must check `status === "success"` themselves.

export interface AdenaAccount {
  address: string;
  chainId: string;
}

interface AdenaResponse<T = unknown> {
  status: "success" | "failure";
  code: number;
  type: string;
  message?: string;
  data?: T;
}

interface AdenaAccountData {
  address: string;
  chainId: string;
  accountNumber?: string;
  sequence?: string;
}

interface AdenaProvider {
  AddEstablish: (siteName: string) => Promise<AdenaResponse>;
  GetAccount: () => Promise<AdenaResponse<AdenaAccountData>>;
  DoContract: (req: {
    messages: {
      type: "/vm.m_call";
      value: {
        caller: string;
        send: string;
        pkg_path: string;
        func: string;
        args: string[];
      };
    }[];
  }) => Promise<AdenaResponse>;
}

declare global {
  interface Window {
    adena?: AdenaProvider;
  }
}

function provider(): AdenaProvider {
  if (typeof window === "undefined" || !window.adena) {
    throw new Error("Adena wallet is not installed");
  }
  return window.adena;
}

export function adenaAvailable(): boolean {
  return typeof window !== "undefined" && !!window.adena;
}

export async function adenaConnect(): Promise<AdenaAccount> {
  const adena = provider();
  const est = await adena.AddEstablish("axon v1");
  if (est.status !== "success" && est.type !== "ALREADY_CONNECTED") {
    throw new Error(est.message || est.type || "Adena connection was rejected");
  }
  const res = await adena.GetAccount();
  if (res.status !== "success" || !res.data) {
    throw new Error(res.message || res.type || "could not read the Adena account");
  }
  return { address: res.data.address, chainId: res.data.chainId };
}

export async function adenaCall(
  account: AdenaAccount,
  pkgPath: string,
  func: string,
  args: string[],
  send = "",
): Promise<void> {
  const adena = provider();
  const res = await adena.DoContract({
    messages: [
      {
        type: "/vm.m_call",
        value: { caller: account.address, send, pkg_path: pkgPath, func, args },
      },
    ],
  });
  // Adena resolves (does not reject) on failure — check the status so
  // the UI never reports a rejected transaction as broadcast.
  if (res.status !== "success") {
    throw new Error(res.message || res.type || "transaction failed in Adena");
  }
}
