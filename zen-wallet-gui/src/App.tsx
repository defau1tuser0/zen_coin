import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { QRCodeCanvas } from "qrcode.react";
import {
  ArrowLeft,
  Check,
  Clock3,
  Copy,
  House,
  Lock,
  Menu,
  PlusCircle,
  Download,
  ShieldCheck,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";

type WalletStatus = "Uninitialized" | "Locked" | "Ready";
type View =
  | "home"
  | "contacts"
  | "history"
  | "profile"
  | "pin-change"
  | "pin-setup"
  | "send"
  | "receive"
  | "onboarding"
  | "create-backup"
  | "import"
  | "unlock";
type ReadyTab = "home" | "contacts" | "history" | "profile";

type ParsedZenRequest = {
  address: string;
  amount?: string;
};

type Contact = {
  name: string;
  address: string;
};

type ContactModalMode = "add" | "edit";

type TransactionHistoryEntry = {
  txId: string;
  amount: number;
  direction: "in" | "out";
  timestamp: number | null;
  relatedAddress: string;
};

type PinSetupSource = "create" | "import";

const ZEN_MULTIPLIER = 100_000_000;
const CONTACTS_STORAGE_KEY = "zen-wallet-contacts";
const DISPLAY_NAME_LIMIT = 20;
const PIN_LENGTH = 6;

function loadStoredContacts(): Contact[] {
  if (typeof window === "undefined") return [];

  try {
    const rawValue = window.localStorage.getItem(CONTACTS_STORAGE_KEY);
    if (!rawValue) return [];

    const parsedValue = JSON.parse(rawValue);
    if (!Array.isArray(parsedValue)) return [];

    return parsedValue.filter((item): item is Contact => {
      return (
        typeof item === "object" &&
        item !== null &&
        typeof item.name === "string" &&
        typeof item.address === "string"
      );
    });
  } catch {
    return [];
  }
}

function formatZen(value: number) {
  const whole = Math.floor(value / ZEN_MULTIPLIER);
  const fractional = String(value % ZEN_MULTIPLIER).padStart(8, "0").replace(/0+$/, "");
  return fractional ? `${whole}.${fractional}` : `${whole}`;
}

function parseZenToZ(value: string) {
  const normalized = value.trim();
  if (!/^\d+(\.\d{0,8})?$/.test(normalized)) return null;
  const [whole, fractional = ""] = normalized.split(".");
  const paddedFractional = `${fractional}00000000`.slice(0, 8);
  return Number(whole) * ZEN_MULTIPLIER + Number(paddedFractional);
}

function parseZenRequest(value: string): ParsedZenRequest | null {
  const normalized = value.trim();
  if (!normalized.toLowerCase().startsWith("zen:")) return null;

  const payload = normalized.slice(4);
  const [address, queryString = ""] = payload.split("?", 2);
  if (!address) return null;

  const params = new URLSearchParams(queryString);
  const amount = params.get("amount") ?? undefined;

  return {
    address,
    amount: amount === "" ? undefined : amount,
  };
}

function isPositiveAmount(value: string) {
  if (!/^\d+(\.\d{0,8})?$/.test(value)) return false;
  return Number(value) > 0;
}

function truncateAddress(value: string) {
  if (value.length <= 22) return value;
  return `${value.slice(0, 12)}...${value.slice(-10)}`;
}

function formatHistoryTimestamp(timestamp: number | null) {
  if (!timestamp) return "Unknown";

  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.getTime())) return "Unknown";

  return new Intl.DateTimeFormat("en-IN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function isValidDisplayName(value: string) {
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= DISPLAY_NAME_LIMIT;
}

function isValidPin(value: string) {
  return value.length === PIN_LENGTH && /^\d{6}$/.test(value);
}

function App() {
  const [view, setView] = useState<View>("unlock");
  const [activeTab, setActiveTab] = useState<ReadyTab>("home");
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [balance, setBalance] = useState(0);
  const [mnemonic, setMnemonic] = useState("");
  const [walletDisplayName, setWalletDisplayName] = useState("");
  const [importMnemonic, setImportMnemonic] = useState("");
  const [pin, setPin] = useState("");
  const [setupPin, setSetupPin] = useState("");
  const [setupPinConfirm, setSetupPinConfirm] = useState("");
  const [pinSetupSource, setPinSetupSource] = useState<PinSetupSource>("create");
  const [currentPin, setCurrentPin] = useState("");
  const [nextPin, setNextPin] = useState("");
  const [nextPinConfirm, setNextPinConfirm] = useState("");
  const [pinFeedback, setPinFeedback] = useState("");
  const [recipientInput, setRecipientInput] = useState("");
  const [amountZen, setAmountZen] = useState("");
  const [receiveAmountZen, setReceiveAmountZen] = useState("");
  const [copyFeedback, setCopyFeedback] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [qrAmountLocked, setQrAmountLocked] = useState(false);
  const [history, setHistory] = useState<TransactionHistoryEntry[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [contacts, setContacts] = useState<Contact[]>(loadStoredContacts);
  const [activeContactKey, setActiveContactKey] = useState("");
  const [isAddContactOpen, setIsAddContactOpen] = useState(false);
  const [contactModalMode, setContactModalMode] = useState<ContactModalMode>("add");
  const [editingContactKey, setEditingContactKey] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactAddress, setContactAddress] = useState("");
  const [contactError, setContactError] = useState("");
  const [isAddressEditable, setIsAddressEditable] = useState(true);

  const [theme, setTheme] = useState<"light" | "dark">(() => {
    if (typeof window !== "undefined") {
      return (window.localStorage.getItem("zen-theme") as "light" | "dark") || "light";
    }
    return "light";
  });

  const [mnemonicPin, setMnemonicPin] = useState("");
  const [mnemonicPinConfirm, setMnemonicPinConfirm] = useState("");
  const [pinSetupStep, setPinSetupStep] = useState<1 | 2>(1);
  const [displayName, setDisplayName] = useState("");
  const [mnemonicPinInput, setMnemonicPinInput] = useState("");
  const [authenticatedMnemonic, setAuthenticatedMnemonic] = useState("");
  const [isMnemonicLoading, setIsMnemonicLoading] = useState(false);

  useEffect(() => {
    void checkStatus();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    document.documentElement.classList.toggle("dark", theme === "dark");
    window.localStorage.setItem("zen-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(contacts));
  }, [contacts]);

  useEffect(() => {
    if (!copyFeedback) return;

    const timeout = window.setTimeout(() => {
      setCopyFeedback("");
    }, 1800);

    return () => window.clearTimeout(timeout);
  }, [copyFeedback]);

  useEffect(() => {
    if (!pinFeedback) return;

    const timeout = window.setTimeout(() => {
      setPinFeedback("");
    }, 1800);

    return () => window.clearTimeout(timeout);
  }, [pinFeedback]);

  useEffect(() => {
    return () => {
      void invoke("set_window_protection", { protected: false });
    };
  }, [view]);

  useEffect(() => {
    const walletReady =
      view === "home" ||
      view === "contacts" ||
      view === "history" ||
      view === "pin-change" ||
      view === "receive" ||
      view === "send";
    if (!walletReady) return;

    const interval = window.setInterval(() => {
      void refresh();
    }, 5000);

    return () => window.clearInterval(interval);
  }, [view]);

  async function checkStatus() {
    try {
      const status = await invoke<WalletStatus>("get_wallet_status");
      if (status === "Uninitialized") {
        clearLocalContacts();
        setView("onboarding");
        return;
      }

      if (status === "Locked") {
        setView("unlock");
        return;
      }

      setActiveTab("home");
      setView("home");
      await loadWallet();
      await loadTransactionHistory();
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function loadWallet() {
    try {
      const addr = await invoke<string>("get_address");
      const bal = await invoke<number>("refresh_balance");
      const name = await invoke<string>("get_display_name");
      setAddress(addr);
      setBalance(bal);
      setDisplayName(name);
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function handleCreateWallet() {
    if (!isValidDisplayName(walletDisplayName)) {
      setErrorMessage(`Display name is required and must be ${DISPLAY_NAME_LIMIT} characters or less.`);
      return;
    }

    try {
      const nextMnemonic = await invoke<string>("generate_mnemonic");
      setMnemonic(nextMnemonic);
      setSetupPin("");
      setSetupPinConfirm("");
      setMnemonicPin("");
      setMnemonicPinConfirm("");
      setPinSetupStep(1);
      setPinSetupSource("create");
      setErrorMessage("");
      setView("create-backup");
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function handleImportWallet(value: string) {
    const normalizedName = walletDisplayName.trim();
    if (!isValidDisplayName(normalizedName)) {
      setErrorMessage(`Display name is required and must be ${DISPLAY_NAME_LIMIT} characters or less.`);
      return;
    }

    try {
      await invoke("import_wallet", {
        mnemonic: value.trim(),
        displayName: normalizedName,
        walletPin: setupPin,
        mnemonicPin: mnemonicPin,
      });
      clearLocalContacts();
      setImportMnemonic("");
      setSetupPin("");
      setSetupPinConfirm("");
      setMnemonicPin("");
      setMnemonicPinConfirm("");
      setPinSetupStep(1);
      setPin("");
      setErrorMessage("");
      await checkStatus();
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function handleUnlock() {
    if (!isValidPin(pin)) {
      setErrorMessage("PIN must be exactly 6 digits.");
      return;
    }

    try {
      await invoke("unlock_wallet", { pin });
      setPin("");
      setErrorMessage("");
      await checkStatus();
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function refresh() {
    try {
      const nextBalance = await invoke<number>("refresh_balance");
      setBalance(nextBalance);
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function loadTransactionHistory() {
    try {
      const nextHistory = await invoke<TransactionHistoryEntry[]>("get_transaction_history");
      setHistory(nextHistory);
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  function resetReadyNavigation(nextView: Extract<View, "home" | "contacts" | "send" | "receive">) {
    setView(nextView);
    setActiveTab(nextView === "contacts" ? "contacts" : "home");
    setIsMenuOpen(false);
  }

  function normalizePinInput(value: string) {
    return value.replace(/\D/g, "").slice(0, PIN_LENGTH);
  }

  function toggleTheme() {
    setTheme((prev) => (prev === "light" ? "dark" : "light"));
    setIsMenuOpen(false);
  }

  function openPinSetup(source: PinSetupSource) {
    setPinSetupSource(source);
    setSetupPin("");
    setSetupPinConfirm("");
    setMnemonicPin("");
    setMnemonicPinConfirm("");
    setPinSetupStep(1);
    setErrorMessage("");
    setView("pin-setup");
  }

  async function handleCompletePinSetup() {
    if (pinSetupStep === 1) {
      if (!isValidPin(setupPin)) {
        setErrorMessage("Wallet PIN must be exactly 6 digits.");
        return;
      }
      if (setupPin !== setupPinConfirm) {
        setErrorMessage("Wallet PINs do not match.");
        return;
      }
      setErrorMessage("");
      setPinSetupStep(2);
      return;
    }

    if (!isValidPin(mnemonicPin)) {
      setErrorMessage("Mnemonic PIN must be exactly 6 digits.");
      return;
    }
    if (mnemonicPin !== mnemonicPinConfirm) {
      setErrorMessage("Mnemonic PINs do not match.");
      return;
    }

    setErrorMessage("");
    await handleImportWallet(pinSetupSource === "create" ? mnemonic : importMnemonic);
  }

  async function handleMnemonicAuth() {
    if (!isValidPin(mnemonicPinInput)) {
      setErrorMessage("PIN must be exactly 6 digits.");
      return;
    }

    setIsMnemonicLoading(true);
    try {
      const mn = await invoke<string>("get_mnemonic", { pin: mnemonicPinInput });
      setAuthenticatedMnemonic(mn);
      setMnemonicPinInput("");
      setErrorMessage("");
      void invoke("set_window_protection", { protected: true });
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsMnemonicLoading(false);
    }
  }

  async function handleChangePin() {
    if (!isValidPin(currentPin) || !isValidPin(nextPin)) {
      setErrorMessage("PIN must be exactly 6 digits.");
      return;
    }

    if (nextPin !== nextPinConfirm) {
      setErrorMessage("New PINs do not match.");
      return;
    }

    try {
      await invoke("change_pin", { currentPin, newPin: nextPin });
      setCurrentPin("");
      setNextPin("");
      setNextPinConfirm("");
      setPinFeedback("PIN updated");
      setErrorMessage("");
      setView("home");
      setActiveTab("home");
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  function handleRecipientChange(value: string) {
    setRecipientInput(value);

    const parsedRequest = parseZenRequest(value);
    if (!parsedRequest) {
      if (qrAmountLocked) {
        setAmountZen("");
      }
      setQrAmountLocked(false);
      return;
    }

    if (parsedRequest.amount !== undefined) {
      setAmountZen(parsedRequest.amount);
      setQrAmountLocked(true);
      return;
    }

    if (qrAmountLocked) {
      setAmountZen("");
    }
    setQrAmountLocked(false);
  }

  function handleReceiveAmountChange(value: string) {
    if (value === "") {
      setReceiveAmountZen("");
      return;
    }

    if (isPositiveAmount(value)) {
      setReceiveAmountZen(value);
      return;
    }

    if (!/^\d*(\.\d{0,8})?$/.test(value)) {
      return;
    }

    setReceiveAmountZen("");
  }

  async function handleCopyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      setCopyFeedback("Address copied");
    } catch (error) {
      setCopyFeedback("");
      setErrorMessage(String(error));
    }
  }

  function clearLocalContacts() {
    setContacts([]);
    setActiveContactKey("");
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(CONTACTS_STORAGE_KEY);
    }
  }

  function openAddContact() {
    setContactModalMode("add");
    setEditingContactKey("");
    setContactName("");
    setContactAddress("");
    setContactError("");
    setIsAddressEditable(true);
    setIsAddContactOpen(true);
  }

  function openAddContactForAddress(nextAddress: string) {
    setContactModalMode("add");
    setEditingContactKey("");
    setContactName("");
    setContactAddress(nextAddress);
    setContactError("");
    setIsAddressEditable(false);
    setIsAddContactOpen(true);
  }

  function openEditContact(contact: Contact) {
    setContactModalMode("edit");
    setEditingContactKey(contact.address);
    setContactName(contact.name);
    setContactAddress(contact.address);
    setContactError("");
    setIsAddressEditable(false);
    setIsAddContactOpen(true);
    setActiveContactKey("");
  }

  function closeAddContact() {
    setIsAddContactOpen(false);
    setContactError("");
    setContactName("");
    setContactAddress("");
    setIsAddressEditable(true);
  }

  function handleSaveContact() {
    const nextName = contactName.trim();
    const nextAddress = contactAddress.trim();
    const editingCurrentContact = contacts.find((contact) => contact.address === editingContactKey);

    if (!nextName || !nextAddress) {
      setContactError("Name and address are required.");
      return;
    }

    const duplicateName = contacts.some(
      (contact) =>
        contact.address !== editingContactKey && contact.name.toLowerCase() === nextName.toLowerCase(),
    );
    if (duplicateName) {
      setContactError("Contact name already exists.");
      return;
    }

    const duplicateAddress = contacts.some(
      (contact) => contact.address !== editingContactKey && contact.address === nextAddress,
    );
    if (duplicateAddress) {
      setContactError("Contact address already exists.");
      return;
    }

    if (contactModalMode === "edit" && editingCurrentContact) {
      setContacts((currentContacts) =>
        currentContacts.map((contact) =>
          contact.address === editingContactKey ? { name: nextName, address: nextAddress } : contact,
        ),
      );
    } else {
      setContacts((currentContacts) => [...currentContacts, { name: nextName, address: nextAddress }]);
    }

    setContactName("");
    setContactAddress("");
    setContactError("");
    setEditingContactKey("");
    setIsAddressEditable(true);
    setIsAddContactOpen(false);
  }

  function openSendForContact(contact: Contact) {
    setRecipientInput(contact.address);
    setAmountZen("");
    setQrAmountLocked(false);
    setView("send");
    setActiveTab("home");
    setIsMenuOpen(false);
  }

  function deleteContact(contact: Contact) {
    setContacts((currentContacts) =>
      currentContacts.filter((currentContact) => currentContact.address !== contact.address),
    );
    setActiveContactKey("");
  }

  async function send() {
    setIsSending(true);

    try {
      const parsedRequest = parseZenRequest(recipientInput);
      const recipient = parsedRequest?.address ?? recipientInput;
      const amount = parseZenToZ(amountZen);

      await invoke("send_tx", { recipient, amount });
      resetReadyNavigation("home");
      await refresh();
      await loadTransactionHistory();
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsSending(false);
    }
  }

  const receiveQrValue = receiveAmountZen
    ? `zen:${address}?amount=${receiveAmountZen}`
    : `zen:${address}`;

  const readyView =
    view === "home" ||
    view === "contacts" ||
    view === "history" ||
    view === "profile" ||
    view === "pin-change" ||
    view === "receive" ||
    view === "send";

  function renderProfile() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <div className="flex flex-col items-center justify-center py-4">
          <div className="flex h-20 w-20 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 dark:text-neutral-100">
            <UserRound className="h-10 w-10" />
          </div>
          <h2 className="mt-4 text-2xl font-semibold text-neutral-950 dark:text-white dark:text-white">{displayName || "Zen User"}</h2>
          <div className="mt-2 flex items-center gap-2 rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-600 dark:text-neutral-400 dark:text-neutral-400">
            <span className="max-w-[180px] truncate">{address}</span>
            <button
              onClick={() => {
                void window.navigator.clipboard.writeText(address);
                setCopyFeedback("Address copied");
              }}
              className="text-neutral-400 transition hover:text-neutral-950 dark:text-white dark:text-white"
            >
              {copyFeedback === "Address copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </button>
          </div>
        </div>

        <div className="mt-6 space-y-4">
          <div className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-5 shadow-sm">
            <h3 className="flex items-center gap-2 text-base font-semibold text-neutral-950 dark:text-white dark:text-white">
              <ShieldCheck className="h-5 w-5 text-emerald-600" />
              Mnemonic seed phrase
            </h3>
            <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">Your mnemonic is the master key to your funds. Never share it.</p>

            {authenticatedMnemonic ? (
              <div className="mt-4 select-none rounded-[1.5rem] bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900 p-4 font-mono text-sm leading-relaxed text-neutral-950 dark:text-white dark:text-white">
                <div className="flex flex-wrap gap-2">
                  {authenticatedMnemonic.split(" ").map((word, index) => (
                    <div key={index} className="flex gap-1.5 rounded-lg bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-2 py-1 border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800">
                      <span className="text-neutral-400">{index + 1}.</span>
                      <span className="font-semibold">{word}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-4 text-[10px] text-red-500 font-medium uppercase tracking-wider text-center">
                  Copiability and Screenshots are disabled for your safety
                </div>
              </div>
            ) : (
              <div className="mt-4">
                <label htmlFor="mnemonic-auth-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
                  Enter Mnemonic PIN to view
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    id="mnemonic-auth-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={PIN_LENGTH}
                    className="w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-3 text-center text-xl tracking-[0.5em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
                    placeholder="******"
                    value={mnemonicPinInput}
                    onChange={(event) => setMnemonicPinInput(normalizePinInput(event.target.value))}
                  />
                  <button
                    disabled={!isValidPin(mnemonicPinInput) || isMnemonicLoading}
                    onClick={() => void handleMnemonicAuth()}
                    className="inline-flex items-center justify-center rounded-[1.5rem] bg-neutral-950 px-5 text-sm font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
                  >
                    {isMnemonicLoading ? "..." : "Unlock"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => setView("pin-change")}
            className="flex w-full items-center justify-between rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-6 py-4 transition hover:bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 dark:text-neutral-100">
                <Lock className="h-5 w-5" />
              </div>
              <div className="text-left">
                <div className="text-sm font-semibold text-neutral-950 dark:text-white dark:text-white">Change Wallet PIN</div>
                <div className="text-xs text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">Security settings</div>
              </div>
            </div>
            <ArrowLeft className="h-5 w-5 rotate-180 text-neutral-400" />
          </button>
        </div>
      </div>
    );
  }

  function renderOnboarding() {
    return (
      <div className="flex flex-1 flex-col justify-center px-6 py-12 text-center">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 dark:text-neutral-100">
          <Wallet className="h-10 w-10" />
        </div>
        <div className="mt-8 space-y-2">
          <h1 className="text-3xl font-semibold text-neutral-950 dark:text-white dark:text-white">Zen Coin Wallet</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">Your decentralized peer-to-peer cryptocurrency.</p>
        </div>
        <div className="mt-8 text-left">
          <label htmlFor="wallet-display-name" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
            Your name
          </label>
          <input
            id="wallet-display-name"
            type="text"
            maxLength={DISPLAY_NAME_LIMIT}
            className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
            placeholder="Enter your name"
            value={walletDisplayName}
            onChange={(event) => setWalletDisplayName(event.target.value)}
          />
          <div className="mt-2 text-right text-xs text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">
            {walletDisplayName.trim().length}/{DISPLAY_NAME_LIMIT}
          </div>
        </div>
        <div className="mt-10 grid gap-4">
          <button
            onClick={handleCreateWallet}
            disabled={!isValidDisplayName(walletDisplayName)}
            className="flex items-center justify-center gap-3 rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800"
          >
            <PlusCircle className="h-5 w-5" />
            Create New Wallet
          </button>
          <button
            onClick={() => setView("import")}
            className="flex items-center justify-center gap-3 rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-5 py-4 text-base font-semibold text-neutral-950 dark:text-white dark:text-white transition hover:bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900"
          >
            <Download className="h-5 w-5" />
            Import Existing Wallet
          </button>
        </div>
      </div>
    );
  }

  function renderPinChange() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <button
          onClick={() => {
            setCurrentPin("");
            setNextPin("");
            setNextPinConfirm("");
            setErrorMessage("");
            setView("profile");
          }}
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-5 shadow-sm">
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white dark:text-white">Change Wallet PIN</h2>
          <div className="mt-5">
            <label htmlFor="current-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Current PIN
            </label>
            <input
              id="current-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={currentPin}
              onChange={(event) => setCurrentPin(normalizePinInput(event.target.value))}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="next-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              New PIN
            </label>
            <input
              id="next-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={nextPin}
              onChange={(event) => setNextPin(normalizePinInput(event.target.value))}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="next-pin-confirm" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Re-enter new PIN
            </label>
            <input
              id="next-pin-confirm"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={nextPinConfirm}
              onChange={(event) => setNextPinConfirm(normalizePinInput(event.target.value))}
            />
          </div>
          {pinFeedback && (
            <div className="mt-4 inline-flex items-center gap-2 text-sm font-medium text-emerald-600">
              <Check className="h-4 w-4" />
              {pinFeedback}
            </div>
          )}
          <button
            disabled={!isValidPin(currentPin) || !isValidPin(nextPin) || !isValidPin(nextPinConfirm)}
            onClick={() => void handleChangePin()}
            className="mt-6 w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
          >
            Update PIN
          </button>
        </div>
      </div>
    );
  }

  function renderCreateBackup() {
    return (
      <div className="flex flex-1 flex-col px-6 py-8">
        <div className="space-y-2">
          <h2 className="text-2xl font-semibold text-neutral-950 dark:text-white dark:text-white">Backup Mnemonic</h2>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">
            Write down these 12 words in order. This is the only way to recover your funds.
          </p>
        </div>
        <div className="mt-6 rounded-[2rem] border border-amber-200 bg-amber-50 p-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {mnemonic.split(" ").map((word, index) => (
              <div key={`${word}-${index}`} className="rounded-2xl bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-3 py-2 text-left shadow-sm">
                <div className="text-xs text-amber-500">{index + 1}</div>
                <div className="font-mono text-sm font-semibold text-amber-950">{word}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-5 rounded-[1.5rem] bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 p-4 text-sm text-neutral-600 dark:text-neutral-400 dark:text-neutral-400">
          <ShieldCheck className="mb-2 h-4 w-4 text-neutral-900 dark:text-neutral-100 dark:text-neutral-100" />
          Never share this phrase. Anyone with these words can take your coins.
        </div>
        <button
          onClick={() => openPinSetup("create")}
          disabled={!isValidDisplayName(walletDisplayName)}
          className="mt-6 rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800"
        >
          Continue to PIN setup
        </button>
      </div>
    );
  }

  function renderImport() {
    return (
      <div className="flex flex-1 flex-col px-6 py-8">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setView("onboarding")}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 dark:text-neutral-400 dark:text-neutral-400 transition hover:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 hover:text-neutral-900 dark:text-neutral-100 dark:text-neutral-100"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h2 className="text-2xl font-semibold text-neutral-950 dark:text-white dark:text-white">Import Wallet</h2>
        </div>
        <div className="mt-6 space-y-4">
          <div>
            <label htmlFor="import-display-name" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Your name
            </label>
            <input
              id="import-display-name"
              type="text"
              maxLength={DISPLAY_NAME_LIMIT}
              className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="Enter your name"
              value={walletDisplayName}
              onChange={(event) => setWalletDisplayName(event.target.value)}
            />
            <div className="mt-2 text-right text-xs text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">
              {walletDisplayName.trim().length}/{DISPLAY_NAME_LIMIT}
            </div>
          </div>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">Paste your 12-word mnemonic phrase below.</p>
          <textarea
            className="h-32 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 font-mono text-sm text-neutral-900 dark:text-neutral-100 dark:text-neutral-100 focus:border-neutral-400 focus:outline-none"
            placeholder="word1 word2 ..."
            value={importMnemonic}
            onChange={(event) => setImportMnemonic(event.target.value)}
          />
          <button
            disabled={!importMnemonic.trim() || !isValidDisplayName(walletDisplayName)}
            onClick={() => openPinSetup("import")}
            className="w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
          >
            Continue to PIN setup
          </button>
        </div>
      </div>
    );
  }

  function renderPinSetup() {
    const isStep1 = pinSetupStep === 1;

    return (
      <div className="flex flex-1 flex-col px-6 py-8">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                if (pinSetupStep === 2) {
                  setPinSetupStep(1);
                  setMnemonicPin("");
                  setMnemonicPinConfirm("");
                } else {
                  setView(pinSetupSource === "create" ? "create-backup" : "import");
                }
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 dark:text-neutral-400 dark:text-neutral-400 transition hover:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 hover:text-neutral-900 dark:text-neutral-100 dark:text-neutral-100"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h2 className="text-2xl font-semibold text-neutral-950 dark:text-white dark:text-white">Set PIN</h2>
          </div>
          <div className="rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 px-3 py-1 text-xs font-bold text-neutral-600 dark:text-neutral-400 dark:text-neutral-400">
            {pinSetupStep}/2
          </div>
        </div>

        <div className="mt-6 space-y-4">
          <div className="rounded-[1.5rem] bg-emerald-50 p-4">
            <h3 className="text-sm font-semibold text-emerald-900">
              {isStep1 ? "Step 1: Wallet PIN" : "Step 2: Mnemonic PIN"}
            </h3>
            <p className="mt-1 text-xs text-emerald-700">
              {isStep1
                ? "Used for daily tasks like unlocking your wallet and sending transactions."
                : "Used ONLY for accessing your 12-word recovery phrase. Keep this extra secure!"}
            </p>
          </div>

          <div>
            <label htmlFor="setup-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Enter {isStep1 ? "Wallet" : "Mnemonic"} PIN
            </label>
            <input
              id="setup-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={isStep1 ? setupPin : mnemonicPin}
              onChange={(event) => {
                const val = normalizePinInput(event.target.value);
                if (isStep1) setSetupPin(val);
                else setMnemonicPin(val);
              }}
            />
          </div>
          <div>
            <label htmlFor="setup-pin-confirm" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Re-enter {isStep1 ? "Wallet" : "Mnemonic"} PIN
            </label>
            <input
              id="setup-pin-confirm"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={isStep1 ? setupPinConfirm : mnemonicPinConfirm}
              onChange={(event) => {
                const val = normalizePinInput(event.target.value);
                if (isStep1) setSetupPinConfirm(val);
                else setMnemonicPinConfirm(val);
              }}
            />
          </div>
          <button
            disabled={
              isStep1
                ? !isValidPin(setupPin) || !isValidPin(setupPinConfirm)
                : !isValidPin(mnemonicPin) || !isValidPin(mnemonicPinConfirm)
            }
            onClick={() => void handleCompletePinSetup()}
            className="w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
          >
            {isStep1 ? "Continue to Step 2" : "Finish Setup"}
          </button>
        </div>
      </div>
    );
  }

  function renderUnlock() {
    return (
      <div className="flex flex-1 flex-col justify-center px-6 py-12 text-center">
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 text-neutral-400">
          <Lock className="h-10 w-10" />
        </div>
        <div className="mt-8 space-y-2">
          <h1 className="text-2xl font-semibold text-neutral-950 dark:text-white dark:text-white">Wallet Locked</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">Enter your PIN to unlock.</p>
        </div>
        <div className="mt-8 space-y-4">
          <input
            type="password"
            inputMode="numeric"
            maxLength={PIN_LENGTH}
            className="w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
            placeholder="******"
            value={pin}
            onChange={(event) => setPin(normalizePinInput(event.target.value))}
          />
          <button
            onClick={handleUnlock}
            className="w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800"
          >
            Unlock
          </button>
        </div>
      </div>
    );
  }

  function renderReadyHeader() {
    return (
      <header className="relative border-b border-neutral-200 px-5 py-4 dark:border-neutral-800">
        <div className="flex items-center justify-between">
          <button
            onClick={() => setIsMenuOpen((current) => !current)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-900 transition hover:bg-neutral-100 dark:text-neutral-100 dark:hover:bg-neutral-800"
            aria-label="Open menu"
          >
            <Menu className="h-6 w-6" />
          </button>
          <div className="text-xl font-semibold tracking-tight text-neutral-950 dark:text-white">Zen Wallet</div>
          <div className="w-10" />
        </div>

        {isMenuOpen && (
          <div className="absolute left-5 top-[4.5rem] z-10 w-36 rounded-2xl border border-neutral-200 bg-white p-2 shadow-lg dark:border-neutral-800 dark:bg-neutral-900">
            <button
              onClick={toggleTheme}
              className="w-full rounded-xl px-3 py-2 text-left text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Theme: {theme === "light" ? "Light" : "Dark"}
            </button>
            <button
              onClick={() => {
                setCurrentPin("");
                setNextPin("");
                setNextPinConfirm("");
                setErrorMessage("");
                setIsMenuOpen(false);
                setView("pin-change");
              }}
              className="w-full rounded-xl px-3 py-2 text-left text-sm font-medium text-neutral-700 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              PIN
            </button>
          </div>
        )}
      </header>
    );
  }

  function renderHome() {
    return (
      <div className="flex flex-1 flex-col justify-between px-6 pb-8 pt-10">
        <div className="flex flex-1 flex-col items-center justify-center text-center">
          <div className="flex items-end gap-3 text-neutral-950 dark:text-white dark:text-white dark:text-white">
            <span className="text-6xl font-semibold leading-none tracking-tight">{formatZen(balance)}</span>
            <span className="pb-2 text-3xl font-medium">Zen</span>
          </div>
          <div className="mt-4 inline-flex items-center gap-2 rounded-full bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-400 dark:text-neutral-400 dark:bg-neutral-800 dark:text-neutral-400">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Wallet Balance
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <button
            onClick={() => resetReadyNavigation("receive")}
            className="rounded-[1.75rem] bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 px-5 py-4 text-lg font-medium text-neutral-950 dark:text-white dark:text-white transition hover:bg-neutral-200 dark:bg-neutral-800 dark:text-white dark:hover:bg-neutral-700"
          >
            Receive
          </button>
          <button
            onClick={() => resetReadyNavigation("send")}
            className="rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-lg font-medium text-white transition hover:bg-neutral-800 dark:bg-white dark:bg-neutral-950 dark:bg-neutral-950 dark:text-neutral-950 dark:text-black dark:text-black dark:hover:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800"
          >
            Send
          </button>
        </div>
      </div>
    );
  }

  function renderContacts() {
    return (
      <div className="relative flex flex-1 flex-col px-6 pb-24 pt-6">
        <div className="space-y-4">
          {contacts.length === 0 ? (
            <div className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-5 py-6 text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400 shadow-sm text-center dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-400">
              No contacts yet.
            </div>
          ) : (
            contacts.map((contact) => (
              <div
                key={contact.address}
                className="group relative rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-2 shadow-sm transition hover:border-neutral-300 dark:border-neutral-800 dark:bg-neutral-900 dark:hover:border-neutral-700"
              >
                <div className="flex items-center gap-3 p-3">
                  <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400">
                    <Users className="h-6 w-6" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="truncate text-base font-semibold text-neutral-950 dark:text-white dark:text-white dark:text-white">{contact.name}</div>
                    <div className="truncate text-xs text-neutral-500 dark:text-neutral-400 dark:text-neutral-400 dark:text-neutral-400">{truncateAddress(contact.address)}</div>
                  </div>
                  <div className="flex gap-1 opacity-0 transition group-hover:opacity-100">
                    <button
                      onClick={() => openEditContact(contact)}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-full text-neutral-400 transition hover:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 hover:text-neutral-950 dark:text-white dark:text-white dark:hover:bg-neutral-800 dark:hover:text-white"
                      title="Edit"
                    >
                      <Users className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => deleteContact(contact)}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-full text-neutral-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20 dark:hover:text-red-400"
                      title="Delete"
                    >
                      <PlusCircle className="h-4 w-4 rotate-45" />
                    </button>
                  </div>
                </div>
                <button
                  onClick={() => openSendForContact(contact)}
                  className="flex w-full items-center justify-center gap-2 rounded-[1.5rem] bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900 py-3 text-sm font-semibold text-neutral-950 dark:text-white dark:text-white transition hover:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 dark:bg-neutral-800 dark:text-white dark:hover:bg-neutral-700"
                >
                  Send Zen
                </button>
              </div>
            ))
          )}
        </div>

        <button
          onClick={openAddContact}
          className="absolute bottom-8 right-6 inline-flex h-14 w-14 items-center justify-center rounded-full bg-neutral-950 text-white shadow-lg transition hover:bg-neutral-800 dark:bg-white dark:bg-neutral-950 dark:bg-neutral-950 dark:text-neutral-950 dark:text-dark dark:text-dark dark:hover:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800"
          aria-label="Add contact"
        >
          <PlusCircle className="h-6 w-6" />
        </button>
      </div>
    );
  }

  function renderContactModal() {
    return (
      <div className="absolute inset-0 z-50 flex items-end bg-black/40">
        <div className="w-full rounded-t-[2.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-6 shadow-2xl animate-in slide-in-from-bottom duration-300">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold text-neutral-950 dark:text-white dark:text-white">
              {contactModalMode === "edit" ? "Edit Contact" : "Add Contact"}
            </h2>
            {!isAddressEditable && contactModalMode === "add" && (
              <span className="rounded-full bg-blue-50 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-blue-600">
                From History
              </span>
            )}
          </div>

          <div className="mt-6 space-y-5">
            <div>
              <label htmlFor="contact-name" className="text-sm font-semibold text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
                Display Name
              </label>
              <input
                id="contact-name"
                type="text"
                autoFocus
                placeholder="How do you want to call them?"
                className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white placeholder:text-neutral-400 focus:border-neutral-950 focus:ring-1 focus:ring-neutral-950 focus:outline-none"
                value={contactName}
                onChange={(event) => setContactName(event.target.value)}
              />
            </div>

            <div>
              <label htmlFor="contact-address" className="text-sm font-semibold text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
                Wallet Address
              </label>
              {isAddressEditable ? (
                <input
                  id="contact-address"
                  type="text"
                  placeholder="Paste address here"
                  className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white placeholder:text-neutral-400 focus:border-neutral-950 focus:ring-1 focus:ring-neutral-950 focus:outline-none"
                  value={contactAddress}
                  onChange={(event) => setContactAddress(event.target.value)}
                />
              ) : (
                <div className="mt-2 flex items-center gap-3 rounded-[1.5rem] bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 px-4 py-4">
                  <span className="flex-1 truncate font-mono text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">
                    {contactAddress}
                  </span>
                  <Lock className="h-4 w-4 text-neutral-400" />
                </div>
              )}
            </div>
          </div>

          {contactError && (
            <div className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-600">
              {contactError}
            </div>
          )}

          <div className="mt-8 grid grid-cols-2 gap-4">
            <button
              onClick={closeAddContact}
              className="rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 py-4 text-base font-bold text-neutral-950 dark:text-white dark:text-white transition hover:bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900 active:scale-95"
            >
              Cancel
            </button>
            <button
              onClick={handleSaveContact}
              disabled={!contactName.trim() || !contactAddress.trim()}
              className="rounded-[1.75rem] bg-neutral-950 py-4 text-base font-bold text-white transition hover:bg-neutral-800 disabled:bg-neutral-200 disabled:text-neutral-400 active:scale-95"
            >
              {contactModalMode === "edit" ? "Update" : "Save Contact"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderReceive() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <button
          onClick={() => resetReadyNavigation("home")}
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-5 shadow-sm">
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white dark:text-white">Receive Zen</h2>
          <div className="mt-5 flex justify-center rounded-[1.75rem] bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900 p-5">
            <QRCodeCanvas value={receiveQrValue} size={208} />
          </div>
          <div className="mt-5">
            <label className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">Wallet address</label>
            <div className="mt-2 rounded-[1.5rem] bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900 px-4 py-4 font-mono text-sm text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              {address}
            </div>
          </div>
          <div className="mt-4">
            <label htmlFor="receive-amount" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Requested amount (optional)
            </label>
            <input
              id="receive-amount"
              type="text"
              inputMode="decimal"
              placeholder="100"
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              value={receiveAmountZen}
              onChange={(event) => handleReceiveAmountChange(event.target.value)}
            />
          </div>
          <button
            onClick={handleCopyAddress}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base font-medium text-neutral-950 dark:text-white dark:text-white transition hover:bg-neutral-50 dark:bg-neutral-900 dark:bg-neutral-900"
          >
            <Copy className="h-4 w-4" />
            Copy address
          </button>
          {copyFeedback && (
            <div className="mt-3 inline-flex items-center gap-2 text-sm font-medium text-emerald-600">
              <Check className="h-4 w-4" />
              {copyFeedback}
            </div>
          )}
        </div>
      </div>
    );
  }

  function renderHistory() {
    const normalizedSearch = historySearch.trim().toLowerCase();
    const contactNamesByAddress = new Map(contacts.map((contact) => [contact.address, contact.name]));
    const filteredHistory = history.filter((entry) => {
      if (!normalizedSearch) return true;

      const contactName = (contactNamesByAddress.get(entry.relatedAddress) ?? "").toLowerCase();
      return (
        entry.relatedAddress.toLowerCase().includes(normalizedSearch) ||
        contactName.includes(normalizedSearch) ||
        entry.direction.toLowerCase().includes(normalizedSearch)
      );
    });

    return (
      <div className="flex flex-1 flex-col overflow-hidden px-6 pb-4 pt-6">
        <div>
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white dark:text-white dark:text-white">History</h2>
          <input
            type="text"
            placeholder="Search by address, contact, or direction"
            className="mt-4 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none dark:border-neutral-800 dark:bg-neutral-900 dark:text-white dark:focus:border-neutral-700"
            value={historySearch}
            onChange={(event) => setHistorySearch(event.target.value)}
          />
        </div>
        <div className="mt-4 flex-1 space-y-3 overflow-y-auto pr-1">
          {filteredHistory.length === 0 ? (
            <div className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-5 py-6 text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400 shadow-sm">
              No transactions found
            </div>
          ) : (
            filteredHistory.map((entry) => {
              const directionIn = entry.direction === "in";
              const contactName = contactNamesByAddress.get(entry.relatedAddress);
              const isKnownContact = Boolean(contactName);

              return (
                <div
                  key={`${entry.direction}-${entry.txId}`}
                  className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-5 py-4 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 items-start gap-3">
                      {isKnownContact ? (
                        <div className="mt-0.5 inline-flex h-9 w-9 items-center justify-center rounded-full bg-blue-50 text-blue-600">
                          <Users className="h-4 w-4" />
                        </div>
                      ) : (
                        <button
                          onClick={() => openAddContactForAddress(entry.relatedAddress)}
                          className="mt-0.5 inline-flex h-9 w-9 items-center justify-center rounded-full bg-red-50 text-red-600 transition hover:bg-red-100"
                          aria-label="Add contact"
                          title="Add contact"
                        >
                          <PlusCircle className="h-4 w-4" />
                        </button>
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-neutral-950 dark:text-white dark:text-white">
                          {contactName ?? truncateAddress(entry.relatedAddress)}
                        </div>
                        {contactName && (
                          <div className="mt-1 font-mono text-xs text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">
                            {truncateAddress(entry.relatedAddress)}
                          </div>
                        )}
                        <div className="mt-2 text-xs text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">{formatHistoryTimestamp(entry.timestamp)}</div>
                      </div>
                    </div>
                    <div className={`text-sm font-semibold ${directionIn ? "text-emerald-600" : "text-red-600"}`}>
                      {directionIn ? "+" : "-"}
                      {formatZen(Math.abs(entry.amount))} Zen
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  }

  function renderPinChange() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <button
          onClick={() => {
            setCurrentPin("");
            setNextPin("");
            setNextPinConfirm("");
            setErrorMessage("");
            setView("home");
            setActiveTab("home");
          }}
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-5 shadow-sm">
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white dark:text-white">Change PIN</h2>
          <div className="mt-5">
            <label htmlFor="current-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Current PIN
            </label>
            <input
              id="current-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={currentPin}
              onChange={(event) => setCurrentPin(normalizePinInput(event.target.value))}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="next-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              New PIN
            </label>
            <input
              id="next-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={nextPin}
              onChange={(event) => setNextPin(normalizePinInput(event.target.value))}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="next-pin-confirm" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Re-enter new PIN
            </label>
            <input
              id="next-pin-confirm"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={nextPinConfirm}
              onChange={(event) => setNextPinConfirm(normalizePinInput(event.target.value))}
            />
          </div>
          {pinFeedback && (
            <div className="mt-4 inline-flex items-center gap-2 text-sm font-medium text-emerald-600">
              <Check className="h-4 w-4" />
              {pinFeedback}
            </div>
          )}
          <button
            disabled={!isValidPin(currentPin) || !isValidPin(nextPin) || !isValidPin(nextPinConfirm)}
            onClick={() => void handleChangePin()}
            className="mt-6 w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
          >
            Update PIN
          </button>
        </div>
      </div>
    );
  }

  function renderSend() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <button
          onClick={() => resetReadyNavigation("home")}
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 p-5 shadow-sm">
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white dark:text-white">Send Zen</h2>
          <div className="mt-5">
            <label htmlFor="send-recipient" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Address or request
            </label>
            <input
              id="send-recipient"
              type="text"
              placeholder="Address or zen:..."
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none"
              value={recipientInput}
              onChange={(event) => handleRecipientChange(event.target.value)}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="send-amount" className="text-sm font-medium text-neutral-700 dark:text-neutral-300 dark:text-neutral-300">
              Amount (zen)
            </label>
            <input
              id="send-amount"
              type="text"
              inputMode="decimal"
              placeholder="0.0"
              disabled={qrAmountLocked}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 bg-white dark:bg-neutral-950 dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white dark:text-white focus:border-neutral-400 focus:outline-none disabled:bg-neutral-100 dark:bg-neutral-800 dark:bg-neutral-800 disabled:text-neutral-500 dark:text-neutral-400 dark:text-neutral-400"
              value={amountZen}
              onChange={(event) => setAmountZen(event.target.value)}
            />
            {qrAmountLocked && <div className="mt-2 text-sm text-neutral-500 dark:text-neutral-400 dark:text-neutral-400">Amount set by request</div>}
          </div>
          <button
            disabled={isSending}
            onClick={() => void send()}
            className="mt-6 w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-base font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
          >
            {isSending ? "Sending..." : "Send Transaction"}
          </button>
        </div>
      </div>
    );
  }

  function renderBottomTabs() {
    const tabs: Array<{ id: ReadyTab; label: string; icon: typeof House }> = [
      { id: "home", label: "Home", icon: House },
      { id: "contacts", label: "Contacts", icon: Users },
      { id: "history", label: "History", icon: Clock3 },
      { id: "profile", label: "Profile", icon: UserRound },
    ];

    return (
      <nav className="border-t border-neutral-200 dark:border-neutral-800 dark:border-neutral-800 px-3 py-3">
        <div className="grid grid-cols-4 gap-1">
          {tabs.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;

            return (
              <button
                key={id}
                onClick={() => {
                  setActiveTab(id);
                  setIsMenuOpen(false);
                  setAuthenticatedMnemonic("");
                  setMnemonicPinInput("");
                  void invoke("set_window_protection", { protected: false });

                  if (id === "home") {
                    setView("home");
                  }
                  if (id === "contacts") {
                    setView("contacts");
                  }
                  if (id === "history") {
                    setView("history");
                    void loadTransactionHistory();
                  }
                  if (id === "profile") {
                    setView("profile");
                  }
                }}
                className={`flex flex-col items-center justify-center gap-1 rounded-2xl px-2 py-2 text-xs transition ${
                  active ? "text-neutral-950 dark:text-white dark:text-white" : "text-slate-400 hover:text-neutral-700 dark:text-neutral-300 dark:text-neutral-300"
                }`}
              >
                <Icon className={`h-5 w-5 ${active ? "stroke-[2.2]" : ""}`} />
                <span className={active ? "font-medium" : "font-normal"}>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    );
  }

  return (
    <div className="min-h-screen bg-[linear-gradient(180deg,#f8fafc_0%,#f1f5f9_100%)] px-4 py-0 dark:bg-[linear-gradient(180deg,#0f172a_0%,#020617_100%)] md:px-6 md:py-6">
      <div className="mx-auto flex min-h-screen w-full max-w-[400px] flex-col overflow-hidden bg-white dark:bg-neutral-950 dark:bg-neutral-950 md:min-h-[820px] md:rounded-[2.75rem] md:border-[6px] md:border-neutral-950 md:shadow-[0_32px_90px_rgba(15,23,42,0.18)] dark:md:border-neutral-800">
        {readyView && renderReadyHeader()}

        {errorMessage && (
          <div className="mx-4 mt-4 rounded-[1.5rem] bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400">{errorMessage}</div>
        )}

        {view === "onboarding" && renderOnboarding()}
        {view === "create-backup" && renderCreateBackup()}
        {view === "import" && renderImport()}
        {view === "pin-setup" && renderPinSetup()}
        {view === "unlock" && renderUnlock()}
        {view === "home" && renderHome()}
        {view === "contacts" && renderContacts()}
        {view === "history" && renderHistory()}
        {view === "profile" && renderProfile()}
        {view === "pin-change" && renderPinChange()}
        {view === "receive" && renderReceive()}
        {view === "send" && renderSend()}

        {readyView && renderBottomTabs()}
        {isAddContactOpen && renderContactModal()}
      </div>
    </div>
  );
}

export default App;
