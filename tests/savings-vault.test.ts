// savings-vault.test.ts

import { describe, it, expect, beforeEach } from "vitest";
import { uintCV } from "@stacks/transactions";

const ERR_INVALID_AMOUNT = 2001;
const ERR_NOT_AUTHORIZED = 2002;
const ERR_VAULT_NOT_FOUND = 2003;
const ERR_MIN_DEPOSIT = 2006;
const ERR_MAX_BALANCE = 2007;
const ERR_INVALID_FEE = 2008;
const ERR_YIELD_CALC = 2009;

interface Vault {
  owner: string;
  balance: number;
  lastDeposit: number;
  createdAt: number;
  accruedYield: number;
  yieldRate: number;
}

interface AdminFee {
  amount: number;
  collectedAt: number;
}

interface Result<T> {
  ok: boolean;
  value: T;
}

class SavingsVaultMock {
  state: {
    nextVaultId: number;
    contractAdmin: string;
    minDeposit: number;
    maxVaultBalance: number;
    withdrawalFee: number;
    adminFeeRate: number;
    vaults: Map<number, Vault>;
    userVaults: Map<string, number | null>;
    adminFees: Map<number, AdminFee>;
  } = {
    nextVaultId: 1,
    contractAdmin: "ST1ADMIN",
    minDeposit: 1000,
    maxVaultBalance: 1000000000,
    withdrawalFee: 10,
    adminFeeRate: 100,
    vaults: new Map(),
    userVaults: new Map(),
    adminFees: new Map(),
  };
  blockHeight: number = 0;
  caller: string = "ST1TEST";
  transfers: Array<{ amount: number; from: string; to: string }> = [];
  nftsMinted: Array<{ id: number; owner: string }> = [];

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      nextVaultId: 1,
      contractAdmin: "ST1ADMIN",
      minDeposit: 1000,
      maxVaultBalance: 1000000000,
      withdrawalFee: 10,
      adminFeeRate: 100,
      vaults: new Map(),
      userVaults: new Map(),
      adminFees: new Map(),
    };
    this.blockHeight = 0;
    this.caller = "ST1TEST";
    this.transfers = [];
    this.nftsMinted = [];
  }

  private calculateYield(vault: Vault): number {
    const periods = this.blockHeight - vault.lastDeposit;
    const rate = vault.yieldRate;
    const bal = vault.balance;
    return Math.floor((bal * (rate * periods)) / 36500);
  }

  private updateYield(vaultId: number, vault: Vault): number {
    const newYield = vault.accruedYield + this.calculateYield(vault);
    const updatedVault: Vault = {
      ...vault,
      lastDeposit: this.blockHeight,
      accruedYield: newYield,
    };
    this.state.vaults.set(vaultId, updatedVault);
    return newYield;
  }

  deposit(amount: number): Result<number> {
    if (amount < this.state.minDeposit) return { ok: false, value: ERR_MIN_DEPOSIT };
    let vaultId = this.state.userVaults.get(this.caller) ?? 0;
    if (!this.state.userVaults.has(this.caller)) {
      vaultId = this.state.nextVaultId;
      if (this.nftsMinted.length >= 1000) return { ok: false, value: ERR_VAULT_NOT_FOUND };
      this.nftsMinted.push({ id: vaultId, owner: this.caller });
      this.state.userVaults.set(this.caller, vaultId);
      this.state.vaults.set(vaultId, {
        owner: this.caller,
        balance: amount,
        lastDeposit: this.blockHeight,
        createdAt: this.blockHeight,
        accruedYield: 0,
        yieldRate: 500,
      });
      this.state.nextVaultId++;
      this.transfers.push({ amount, from: this.caller, to: "contract" });
      return { ok: true, value: vaultId };
    } else {
      const vault = this.state.vaults.get(vaultId!);
      if (!vault) return { ok: false, value: ERR_VAULT_NOT_FOUND };
      if (vault.owner !== this.caller) return { ok: false, value: ERR_NOT_AUTHORIZED };
      if (vault.balance + amount > this.state.maxVaultBalance) return { ok: false, value: ERR_MAX_BALANCE };
      this.updateYield(vaultId, vault);
      const updatedVault: Vault = {
        ...vault,
        balance: vault.balance + amount,
        lastDeposit: this.blockHeight,
      };
      this.state.vaults.set(vaultId, updatedVault);
      this.transfers.push({ amount, from: this.caller, to: "contract" });
      return { ok: true, value: vaultId };
    }
  }

  withdraw(vaultId: number, amount: number): Result<boolean> {
    const vault = this.state.vaults.get(vaultId);
    if (!vault) return { ok: false, value: false };
    if (vault.owner !== this.caller) return { ok: false, value: false };
    if (vault.balance < amount) return { ok: false, value: ERR_INVALID_AMOUNT };
    const newYield = this.updateYield(vaultId, vault);
    const feeAmount = Math.floor((amount * this.state.withdrawalFee) / 10000);
    const netAmount = amount - feeAmount;
    const updatedVault: Vault = {
      ...vault,
      balance: vault.balance - amount,
      lastDeposit: vault.lastDeposit,
      accruedYield: newYield,
    };
    this.state.vaults.set(vaultId, updatedVault);
    this.transfers.push({ amount: netAmount, from: "contract", to: this.caller });
    this.transfers.push({ amount: feeAmount, from: "contract", to: this.state.contractAdmin });
    this.state.adminFees.set(this.blockHeight, { amount: feeAmount, collectedAt: this.blockHeight });
    return { ok: true, value: true };
  }

  claimYield(vaultId: number): Result<number> {
    const vault = this.state.vaults.get(vaultId);
    if (!vault) return { ok: false, value: 0 };
    if (vault.owner !== this.caller) return { ok: false, value: ERR_NOT_AUTHORIZED };
    const newYield = this.updateYield(vaultId, vault);
    if (newYield === 0) return { ok: false, value: ERR_YIELD_CALC };
    const adminCut = Math.floor((newYield * this.state.adminFeeRate) / 10000);
    const userYield = newYield - adminCut;
    const updatedVault: Vault = {
      ...vault,
      lastDeposit: this.blockHeight,
      accruedYield: 0,
    };
    this.state.vaults.set(vaultId, updatedVault);
    this.transfers.push({ amount: userYield, from: "contract", to: this.caller });
    this.transfers.push({ amount: adminCut, from: "contract", to: this.state.contractAdmin });
    this.state.adminFees.set(this.blockHeight, { amount: adminCut, collectedAt: this.blockHeight });
    return { ok: true, value: userYield };
  }

  getVault(vaultId: number): Vault | null {
    return this.state.vaults.get(vaultId) ?? null;
  }

  getUserVault(user: string): number | null {
    return this.state.userVaults.get(user) ?? null;
  }

  getAccruedYield(vaultId: number): number {
    const vault = this.state.vaults.get(vaultId);
    if (!vault) return 0;
    return vault.accruedYield + this.calculateYield(vault);
  }

  setAdmin(newAdmin: string): Result<boolean> {
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    this.state.contractAdmin = newAdmin;
    return { ok: true, value: true };
  }

  setMinDeposit(newMin: number): Result<boolean> {
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    if (newMin <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    this.state.minDeposit = newMin;
    return { ok: true, value: true };
  }

  setMaxVaultBalance(newMax: number): Result<boolean> {
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    if (newMax <= 0) return { ok: false, value: ERR_INVALID_AMOUNT };
    this.state.maxVaultBalance = newMax;
    return { ok: true, value: true };
  }

  setWithdrawalFee(newFee: number): Result<boolean> {
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    if (newFee > 1000) return { ok: false, value: ERR_INVALID_FEE };
    this.state.withdrawalFee = newFee;
    return { ok: true, value: true };
  }

  setAdminFeeRate(newRate: number): Result<boolean> {
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    if (newRate > 1000) return { ok: false, value: ERR_INVALID_FEE };
    this.state.adminFeeRate = newRate;
    return { ok: true, value: true };
  }

  setYieldRate(vaultId: number, newRate: number): Result<boolean> {
    const vault = this.state.vaults.get(vaultId);
    if (!vault) return { ok: false, value: false };
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    if (newRate > 10000) return { ok: false, value: ERR_INVALID_FEE };
    const updatedVault: Vault = { ...vault, yieldRate: newRate };
    this.state.vaults.set(vaultId, updatedVault);
    return { ok: true, value: true };
  }

  getAdminFees(timestamp: number): AdminFee | null {
    return this.state.adminFees.get(timestamp) ?? null;
  }

  collectAdminFees(): Result<boolean> {
    if (this.caller !== this.state.contractAdmin) return { ok: false, value: false };
    return { ok: true, value: true };
  }
}

describe("SavingsVault", () => {
  let contract: SavingsVaultMock;

  beforeEach(() => {
    contract = new SavingsVaultMock();
    contract.reset();
  });

  it("deposits and mints new vault successfully", () => {
    contract.blockHeight = 100;
    const result = contract.deposit(2000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(1);
    expect(contract.nftsMinted).toEqual([{ id: 1, owner: "ST1TEST" }]);
    expect(contract.transfers).toEqual([{ amount: 2000, from: "ST1TEST", to: "contract" }]);
    const vault = contract.getVault(1);
    expect(vault?.balance).toBe(2000);
    expect(vault?.lastDeposit).toBe(100);
    expect(vault?.createdAt).toBe(100);
    expect(vault?.accruedYield).toBe(0);
    expect(vault?.yieldRate).toBe(500);
  });

  it("rejects deposit below min deposit", () => {
    const result = contract.deposit(500);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_MIN_DEPOSIT);
  });

  it("withdraws successfully with fee deduction", () => {
    contract.blockHeight = 100;
    contract.deposit(5000);
    contract.blockHeight = 150;
    const result = contract.withdraw(1, 2000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.transfers.length).toBe(3);
    expect(contract.transfers[1].amount).toBe(1998);
    expect(contract.transfers[1].to).toBe("ST1TEST");
    expect(contract.transfers[2].amount).toBe(2);
    expect(contract.transfers[2].to).toBe("ST1ADMIN");
    const vault = contract.getVault(1);
    expect(vault?.balance).toBe(3000);
  });

  it("rejects withdrawal for unauthorized user", () => {
    contract.deposit(2000);
    contract.caller = "ST2FAKE";
    const result = contract.withdraw(1, 1000);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("rejects withdrawal exceeding balance", () => {
    contract.deposit(1000);
    const result = contract.withdraw(1, 2000);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_AMOUNT);
  });

  it("claims yield successfully with admin cut", () => {
    contract.blockHeight = 100;
    contract.deposit(10000);
    contract.blockHeight = 500;
    const result = contract.claimYield(1);
    expect(result.ok).toBe(true);
    expect(result.value).toBeGreaterThan(0);
    const vault = contract.getVault(1);
    expect(vault?.accruedYield).toBe(0);
    expect(contract.transfers[1].amount).toBeGreaterThan(0);
    expect(contract.transfers[1].to).toBe("ST1TEST");
    expect(contract.transfers[2].amount).toBeGreaterThan(0);
    expect(contract.transfers[2].to).toBe("ST1ADMIN");
  });

  it("rejects yield claim for zero yield", () => {
    contract.deposit(1000);
    const result = contract.claimYield(1);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_YIELD_CALC);
  });

  it("sets admin successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setAdmin("ST2ADMIN");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.contractAdmin).toBe("ST2ADMIN");
  });

  it("rejects set admin for unauthorized", () => {
    const result = contract.setAdmin("ST2ADMIN");
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("sets min deposit successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setMinDeposit(2000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.minDeposit).toBe(2000);
  });

  it("rejects invalid min deposit", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setMinDeposit(0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_AMOUNT);
  });

  it("sets max vault balance successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setMaxVaultBalance(500000000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.maxVaultBalance).toBe(500000000);
  });

  it("sets withdrawal fee successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setWithdrawalFee(50);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.withdrawalFee).toBe(50);
  });

  it("rejects invalid withdrawal fee", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setWithdrawalFee(1001);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_FEE);
  });

  it("sets admin fee rate successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.setAdminFeeRate(200);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    expect(contract.state.adminFeeRate).toBe(200);
  });

  it("sets yield rate successfully", () => {
    contract.deposit(1000);
    contract.caller = "ST1ADMIN";
    const result = contract.setYieldRate(1, 1000);
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
    const vault = contract.getVault(1);
    expect(vault?.yieldRate).toBe(1000);
  });

  it("rejects set yield rate for invalid rate", () => {
    contract.deposit(1000);
    contract.caller = "ST1ADMIN";
    const result = contract.setYieldRate(1, 10001);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_FEE);
  });

  it("collects admin fees successfully", () => {
    contract.caller = "ST1ADMIN";
    const result = contract.collectAdminFees();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(true);
  });

  it("rejects collect admin fees for unauthorized", () => {
    const result = contract.collectAdminFees();
    expect(result.ok).toBe(false);
    expect(result.value).toBe(false);
  });

  it("parses uint with Clarity", () => {
    const cv = uintCV(1000);
    expect(Number(cv.value)).toBe(1000);
  });
});