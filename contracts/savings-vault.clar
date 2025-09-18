;; savings-vault.clar

(impl-trait 'SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9.nft-trait.nft-trait)

(define-non-fungible-token savings-vault uint)

(define-data-var next-vault-id uint u1)
(define-data-var contract-admin principal tx-sender)
(define-data-var min-deposit uint u1000)
(define-data-var max-vault-balance uint u1000000000)
(define-data-var withdrawal-fee uint u10)
(define-data-var admin-fee-rate uint u100)

(define-map vaults
  uint
  {
    owner: principal,
    balance: uint,
    last-deposit: uint,
    created-at: uint,
    accrued-yield: uint,
    yield-rate: uint
  }
)

(define-map user-vaults principal (optional uint))

(define-map admin-fees uint { amount: uint, collected-at: uint })

(define-constant ERR-INVALID-AMOUNT u2001)
(define-constant ERR-NOT-AUTHORIZED u2002)
(define-constant ERR-VAULT-NOT-FOUND u2003)
(define-constant ERR-ALREADY-HAS-VAULT u2004)
(define-constant ERR-TRANSFER-FAILED u2005)
(define-constant ERR-MIN-DEPOSIT u2006)
(define-constant ERR-MAX-BALANCE u2007)
(define-constant ERR-INVALID-FEE u2008)
(define-constant ERR-YIELD-CALC u2009)

(define-private (emit-deposit-event (vault-id uint) (amount uint) (user principal))
  (print { event: "deposit", vault-id: vault-id, amount: amount, user: user, block-height: block-height }))

(define-private (emit-withdrawal-event (vault-id uint) (amount uint) (user principal))
  (print { event: "withdrawal", vault-id: vault-id, amount: amount, user: user, block-height: block-height }))

(define-private (emit-yield-accrual-event (vault-id uint) (yield uint) (user principal))
  (print { event: "yield-accrued", vault-id: vault-id, yield: yield, user: user, block-height: block-height }))

(define-private (calculate-yield (vault (tuple (balance uint) (last-deposit uint) (yield-rate uint))))
  (let ((periods (- block-height (get last-deposit vault)))
        (rate (get yield-rate vault))
        (bal (get balance vault)))
    (* bal (/ (* rate periods) u36500))))

(define-private (update-yield (vault-id uint) (vault (tuple (owner principal) (balance uint) (last-deposit uint) (created-at uint) (accrued-yield uint) (yield-rate uint))))
  (let ((new-yield (+ (get accrued-yield vault) (calculate-yield vault))))
    (map-set vaults vault-id
      {
        owner: (get owner vault),
        balance: (get balance vault),
        last-deposit: block-height,
        created-at: (get created-at vault),
        accrued-yield: new-yield,
        yield-rate: (get yield-rate vault)
      })
    new-yield))

(define-public (deposit (amount uint))
  (let ((caller tx-sender)
        (vault-id-opt (map-get? user-vaults caller))
        (vault-id (if (is-none vault-id-opt)
                      (var-get next-vault-id)
                      (unwrap! vault-id-opt (err ERR-VAULT-NOT-FOUND)))))
    (asserts! (>= amount (var-get min-deposit)) (err ERR-MIN-DEPOSIT))
    (if (is-none vault-id-opt)
      (begin
        (try! (nft-mint? savings-vault vault-id caller))
        (map-insert user-vaults caller (some vault-id))
        (map-insert vaults vault-id
          {
            owner: caller,
            balance: amount,
            last-deposit: block-height,
            created-at: block-height,
            accrued-yield: u0,
            yield-rate: u500
          })
        (var-set next-vault-id (+ vault-id u1))
        (try! (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer amount caller (as-contract tx-sender) none))
        (emit-deposit-event vault-id amount caller)
        (ok vault-id))
      (begin
        (let ((vault (unwrap! (map-get? vaults vault-id) (err ERR-VAULT-NOT-FOUND))))
          (asserts! (is-eq (get owner vault) caller) (err ERR-NOT-AUTHORIZED))
          (asserts! (<= (+ (get balance vault) amount) (var-get max-vault-balance)) (err ERR-MAX-BALANCE))
          (let ((new-yield (update-yield vault-id vault)))
            (emit-yield-accrual-event vault-id new-yield caller))
          (try! (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer amount caller (as-contract tx-sender) none))
          (map-set vaults vault-id
            {
              owner: caller,
              balance: (+ (get balance vault) amount),
              last-deposit: block-height,
              created-at: (get created-at vault),
              accrued-yield: (get accrued-yield vault),
              yield-rate: (get yield-rate vault)
            })
          (emit-deposit-event vault-id amount caller)
          (ok vault-id))))))

(define-public (withdraw (vault-id uint) (amount uint))
  (let ((caller tx-sender)
        (vault (unwrap! (map-get? vaults vault-id) (err ERR-VAULT-NOT-FOUND))))
    (asserts! (is-eq (get owner vault) caller) (err ERR-NOT-AUTHORIZED))
    (asserts! (>= (get balance vault) amount) (err ERR-INVALID-AMOUNT))
    (let ((new-yield (update-yield vault-id vault))
          (fee-amount (/ (* amount (var-get withdrawal-fee)) u10000))
          (net-amount (- amount fee-amount)))
      (map-set vaults vault-id
        {
          owner: caller,
          balance: (- (get balance vault) amount),
          last-deposit: (get last-deposit vault),
          created-at: (get created-at vault),
          accrued-yield: new-yield,
          yield-rate: (get yield-rate vault)
        })
      (try! (as-contract (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer net-amount tx-sender caller none)))
      (try! (as-contract (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer fee-amount tx-sender (var-get contract-admin) none)))
      (map-insert admin-fees block-height { amount: fee-amount, collected-at: block-height })
      (emit-withdrawal-event vault-id amount caller)
      (ok true))))

(define-public (claim-yield (vault-id uint))
  (let ((caller tx-sender)
        (vault (unwrap! (map-get? vaults vault-id) (err ERR-VAULT-NOT-FOUND))))
    (asserts! (is-eq (get owner vault) caller) (err ERR-NOT-AUTHORIZED))
    (let ((new-yield (update-yield vault-id vault))
          (admin-cut (/ (* new-yield (var-get admin-fee-rate)) u10000))
          (user-yield (- new-yield admin-cut)))
      (asserts! (> user-yield u0) (err ERR-YIELD-CALC))
      (map-set vaults vault-id
        {
          owner: caller,
          balance: (get balance vault),
          last-deposit: block-height,
          created-at: (get created-at vault),
          accrued-yield: u0,
          yield-rate: (get yield-rate vault)
        })
      (try! (as-contract (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer user-yield tx-sender caller none)))
      (try! (as-contract (contract-call? 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.sip-010-token transfer admin-cut tx-sender (var-get contract-admin) none)))
      (map-insert admin-fees block-height { amount: admin-cut, collected-at: block-height })
      (emit-yield-accrual-event vault-id user-yield caller)
      (ok user-yield))))

(define-read-only (get-vault (vault-id uint))
  (map-get? vaults vault-id))

(define-read-only (get-user-vault (user principal))
  (map-get? user-vaults user))

(define-read-only (get-accrued-yield (vault-id uint))
  (let ((vault (unwrap! (map-get? vaults vault-id) (err u0))))
    (+ (get accrued-yield vault) (calculate-yield vault))))

(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (var-set contract-admin new-admin)
    (ok true)))

(define-public (set-min-deposit (new-min uint))
  (begin
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (> new-min u0) (err ERR-INVALID-AMOUNT))
    (var-set min-deposit new-min)
    (ok true)))

(define-public (set-max-vault-balance (new-max uint))
  (begin
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (> new-max u0) (err ERR-INVALID-AMOUNT))
    (var-set max-vault-balance new-max)
    (ok true)))

(define-public (set-withdrawal-fee (new-fee uint))
  (begin
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (<= new-fee u1000) (err ERR-INVALID-FEE))
    (var-set withdrawal-fee new-fee)
    (ok true)))

(define-public (set-admin-fee-rate (new-rate uint))
  (begin
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (<= new-rate u1000) (err ERR-INVALID-FEE))
    (var-set admin-fee-rate new-rate)
    (ok true)))

(define-public (set-yield-rate (vault-id uint) (new-rate uint))
  (let ((vault (unwrap! (map-get? vaults vault-id) (err ERR-VAULT-NOT-FOUND))))
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (asserts! (<= new-rate u10000) (err ERR-INVALID-FEE))
    (map-set vaults vault-id
      {
        owner: (get owner vault),
        balance: (get balance vault),
        last-deposit: (get last-deposit vault),
        created-at: (get created-at vault),
        accrued-yield: (get accrued-yield vault),
        yield-rate: new-rate
      })
    (ok true)))

(define-read-only (get-admin-fees (timestamp uint))
  (map-get? admin-fees timestamp))

(define-public (collect-admin-fees)
  (begin
    (asserts! (is-eq tx-sender (var-get contract-admin)) (err ERR-NOT-AUTHORIZED))
    (ok true)))