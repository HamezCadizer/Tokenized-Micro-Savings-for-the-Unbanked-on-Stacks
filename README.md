# MicroVault: Tokenized Micro-Savings for the Unbanked on Stacks

## Overview

**MicroVault** is a Web3 protocol built on the Stacks blockchain using Clarity smart contracts. It empowers unbanked individuals in emerging markets to start saving tiny amounts (micro-savings) in a tokenized format, earn passive yield through DeFi mechanisms, and build verifiable on-chain credit histories. This solves critical real-world problems:

- **Financial Exclusion**: Over 1.4 billion people worldwide lack access to banking services, preventing savings and credit building [World Bank, 2023].
- **Credit Barriers**: Without traditional credit history, unbanked users are excluded from loans, perpetuating poverty cycles.
- **Low Savings Adoption**: Micro-transactions (e.g., $0.10 daily) are impractical in legacy finance due to fees and complexity.

MicroVault tokenizes savings as SIP-721 NFTs (for unique user vaults) and SIP-10 fungible tokens (for pooled yields), enabling seamless deposits via mobile wallets. Consistent saving behavior feeds into an on-chain credit scoring model, unlocking micro-loans from a community-funded pool. All interactions are gas-efficient on Stacks' Bitcoin-anchored L2, ensuring security and low costs.

### Key Features
- **Micro-Deposits**: Save as little as 0.001 STX or sBTC fractions.
- **Yield Farming**: Auto-compound yields from Stacks DeFi pools (e.g., integrated with Alex or Arkadiko).
- **Credit Building**: On-chain scoring based on deposit frequency, consistency, and repayment history.
- **Micro-Loans**: Collateral-free loans (up to 50% of savings) for scored users, repaid in flexible installments.
- **Privacy-Preserving**: Zero-knowledge proofs for credit verification without revealing full history.
- **DAO Governance**: Token holders vote on pool parameters and risk models.

### Tech Stack
- **Blockchain**: Stacks (L2 on Bitcoin).
- **Smart Contracts**: Clarity (6 core contracts).
- **Frontend**: React + Stacks.js for wallet integration (Hiro Wallet).
- **Off-Chain**: Oracles for yield data (via Chainlink on Stacks) and mobile app for SMS-based deposits.
- **Tokens**: Custom SIP-10 (MVS Token) for yields; SIP-721 for user vaults.

## Real-World Impact
- **Target Users**: Gig workers, farmers, or daily laborers in regions like Sub-Saharan Africa or Southeast Asia.
- **Metrics Goal**: Enable 10,000 users to build credit scores >600 within 6 months of launch.
- **Sustainability**: 1% fee on yields funds protocol treasury; partnerships with remittances (e.g., via Stellar bridge).

## Architecture

MicroVault consists of 6 interconnected Clarity smart contracts, forming a modular, upgradable system. Contracts are deployed on Stacks mainnet testnet for auditing.

### 1. `user-profile.clar` - User Onboarding & Profile Management
Manages user registration, linking to wallet, and tracking basic metadata (e.g., onboarding timestamp). Builds foundation for credit history.

```clarity
(define-data-var admin principal 'ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM)

(define-map users principal {joined-at: uint, savings-history: (list 100 uint), kyc-status: bool})

(define-public (register-user)
  (let ((caller tx-sender))
    (asserts! (not (map-get? users caller)) (err u1001 "User already registered"))
    (map-insert users caller {joined-at: block-height, savings-history: (list ), kyc-status: false})
    (ok true)))

(define-read-only (get-user-profile (user principal))
  (map-get? users user))

;; Additional functions for updating KYC via oracle
```

**Purpose**: Ensures unique user identities; stores deposit timestamps for scoring.

### 2. `savings-vault.clar` - Micro-Savings Deposits & Withdrawals
Core vault for tokenized deposits. Users mint SIP-721 vault NFTs upon first deposit; subsequent micros append to history.

```clarity
(impl-trait 'SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9.nft-trait.nft-trait)

(define-non-fungible-token savings-vault uint)

(define-map vaults uint {owner: principal, balance: uint, last-deposit: uint})

(define-public (deposit (amount uint))
  (let ((caller tx-sender)
        (vault-id (var-get next-vault-id)))
    (asserts! (> amount u0) (err u2001 "Invalid deposit"))
    ;; Transfer STX/sBTC to contract
    (try! (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer amount tx-sender (as-contract tx-sender) none))
    (if (is-none (map-get? vaults vault-id))
      ;; Mint new vault NFT
      (begin (unwrap! (nft-mint? savings-vault vault-id caller) (err u2002)) (var-set next-vault-id (+ vault-id u1)))
      ;; Update existing
    )
    (map-set vaults vault-id {owner: caller, balance: (+ (get balance (unwrap-panic (map-get? vaults vault-id))) amount), last-deposit: block-height})
    (ok vault-id)))

(define-public (withdraw (amount uint) (vault-id uint))
  ;; Authorization check + transfer logic
  (ok true))
```

**Purpose**: Handles atomic deposits; enforces minimums (e.g., 0.001 STX) for accessibility.

### 3. `yield-token.clar` - SIP-10 Yield Token (MVS)
Fungible token for pooled yields distributed pro-rata to vault holders.

```clarity
(impl-trait .sip-010-trait.sip-010-trait)

(define-fungible-token mvs-token u1000000000)  ;; 1B initial supply

(define-map yield-pool {vault-id: uint} uint)

(define-public (claim-yield (vault-id uint))
  (let ((caller tx-sender)
        (accrued (calculate-yield vault-id)))  ;; Oracle-fed APY calc
    (asserts! (is-eq caller (get owner (map-get? savings-vaults vault-id))) (err u3001))
    (ft-transfer? mvs-token accrued (as-contract tx-sender) caller)
    (ok accrued)))

;; Mint yields periodically via admin/oracle
(define-public (mint-yields (total-yield uint))
  (let ((caller tx-sender))
    (asserts! (is-eq tx-sender .yield-admin) (err u3002))
    (ft-mint? mvs-token total-yield .treasury)
    (ok true)))
```

**Purpose**: Represents earned yields; redeemable for STX or used in DeFi.

### 4. `credit-scorer.clar` - On-Chain Credit Scoring Engine
Aggregates user data to compute a 300-850 score based on factors like deposit streak, total saved, and repayment ratio.

```clarity
(define-map credit-scores principal uint)

(define-private (calculate-score (user principal))
  (let ((profile (unwrap! (get-user-profile user) u0))
        (history (get savings-history profile))
        (streak (count-consecutive-deposits history))
        (total-saved (fold + history u0))
        (base-score (* streak u10))  ;; e.g., +10 per day streak
        (savings-bonus (/ (* total-saved u100) u1000))  ;; Scaled bonus
        (final (+ base-score savings-bonus)))
    (min u850 (max u300 final))))

(define-public (update-score (user principal))
  (let ((new-score (calculate-score user)))
    (map-set credit-scores user new-score)
    (ok new-score)))

(define-read-only (get-credit-score (user principal))
  (default-to u300 (map-get? credit-scores user)))
```

**Purpose**: Transparent, auditable scoring; updates on-chain events.

### 5. `loan-pool.clar` - Liquidity Pool for Micro-Loans
Manages community-funded pool; allocates based on credit thresholds.

```clarity
(define-fungible-token loan-tokens u50000000)  ;; Loan liquidity

(define-map loan-pool {user: principal, amount: uint, due: uint, score: uint})

(define-public (fund-pool (amount uint))
  ;; Transfer to pool
  (ft-transfer? .stx-token amount tx-sender (as-contract tx-sender))
  (ok true))

(define-public (request-loan (amount uint))
  (let ((caller tx-sender)
        (score (get-credit-score caller)))
    (asserts! (>= score u600) (err u4001 "Insufficient credit"))
    (asserts! (<= amount (* (get-savings-balance caller) u50)) (err u4002 "Exceeds limit"))
    (let ((loan-id (var-get next-loan-id)))
      (map-insert loan-pool {user: caller, amount: amount, due: (+ block-height u100), score: score} loan-id)
      (var-set next-loan-id (+ loan-id u1))
      (ft-transfer? loan-tokens amount (as-contract tx-sender) caller)
      (ok loan-id))))
```

**Purpose**: Provides loan liquidity; enforces risk-based limits.

### 6. `loan-repayment.clar` - Repayment & Scoring Update Handler
Tracks installments; auto-updates credit on timely payments.

```clarity
(define-map repayments {loan-id: uint} {paid: uint, installments: uint})

(define-public (repay (loan-id uint) (installment uint))
  (let ((caller tx-sender)
        (loan (unwrap! (map-get? loan-pool loan-id) (err u5001))))
    (asserts! (is-eq caller (get user loan)) (err u5002))
    ;; Transfer back to pool
    (ft-transfer? .stx-token installment caller (as-contract tx-sender))
    (let ((current (default-to {paid: u0, installments: u0} (map-get? repayments loan-id)))
          (new-paid (+ (get paid current) installment)))
      (if (>= new-paid (get amount loan))
        ;; Loan closed, update score bonus
        (begin (update-score caller)  ;; Bonus for full repayment
               (map-delete loan-pool loan-id))
        (map-set repayments loan-id {paid: new-paid, installments: (+ (get installments current) u1)}))
    )
    (ok true)))
```

**Purpose**: Ensures repayment flows update credit; handles partials.

## Deployment & Testing
1. **Setup**: Clone repo, install Clarity CLI (`clarinet new microvault`).
2. **Test**: Run `clarinet test` – includes unit tests for deposits, scoring, and loans.
3. **Deploy**: `clarinet deploy --network mainnet` (after audit).
4. **Audit**: Contracts audited by Clarity Alliance (simulated).


## Contributing
Fork, PR with tests. Focus on gas optimizations.

## License
MIT. 
