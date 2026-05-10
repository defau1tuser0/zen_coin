import { useEffect, useState, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrent as getCurrentDeepLinks, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { isPermissionGranted, requestPermission, onAction } from "@tauri-apps/plugin-notification";
import QrScanner from "qr-scanner";
import { QRCodeCanvas } from "qrcode.react";
import {
  ArrowLeft,
  Camera,
  Check,
  Clock3,
  Copy,
  Image,
  Keyboard,
  House,
  Lock,
  Menu,
  Plus,
  PlusCircle,
  Download,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  UserRound,
  Users,
  Settings,
  Server,
} from "lucide-react";

import darkSplashVideo from "../assets/opening_animation/Simple_android_ZenDark.mp4";
import lightSplashVideo from "../assets/opening_animation/Simple_android_ZenLight.mp4";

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
type SendMode = "scanner" | "keyboard";

const ZEN_MULTIPLIER = 100_000_000;
const CONTACTS_STORAGE_KEY = "zen-wallet-contacts";
const PROFILE_IMAGE_STORAGE_KEY = "zen-wallet-profile-image";
const DISPLAY_NAME_LIMIT = 20;
const ADDRESS_LENGTH = 64;
const PIN_LENGTH = 6;
const DEFAULT_SCANNER_MESSAGE = "Point your camera at a Zen QR code.";
const PULL_TRIGGER_DISTANCE = 72;
const MAX_PULL_DISTANCE = 96;
const PULL_REFRESH_TIMEOUT_MS = 10_000;
const PULL_REFRESH_POLL_MS = 1_500;
const PULL_START_ZONE_PX = 120;

function loadStoredContacts(): Contact[] {
  if (typeof window === "undefined") return [];

  try {
    const rawValue = localStorage.getItem(CONTACTS_STORAGE_KEY);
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

function formatAmount(value: number) {
  const absValue = Math.abs(value);
  if (absValue === 0) return "0 Zen";
  // If less than 0.001 Zen (100,000 Z), show as Z
  if (absValue < 100_000) {
    return `${absValue} Z`;
  }
  return `${formatZen(absValue)} Zen`;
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
  return `${value.slice(0, 8)}...${value.slice(-8)}`;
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

function isReadyWalletView(view: View) {
  return (
    view === "home" ||
    view === "contacts" ||
    view === "history" ||
    view === "profile" ||
    view === "pin-change" ||
    view === "receive" ||
    view === "send"
  );
}

function isAndroidDevice() {
  if (typeof navigator === "undefined") return false;
  return /android/i.test(navigator.userAgent);
}

function getScannerErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === QrScanner.NO_QR_CODE_FOUND) return "No QR code found.";
  if (message.toLowerCase().includes("permission")) {
    return "Camera access was denied. Use Keyboard or Gallery to continue.";
  }
  return message;
}

function SwipeableBanner({
  children,
  onDismiss,
  className = "",
}: {
  children: React.ReactNode;
  onDismiss: () => void;
  className?: string;
}) {
  const [offsetX, setOffsetX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const startX = useRef(0);

  const handlePointerDown = (e: React.PointerEvent) => {
    startX.current = e.clientX;
    setIsDragging(true);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging) return;
    const diff = e.clientX - startX.current;
    setOffsetX(diff);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isDragging) return;
    setIsDragging(false);
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);

    if (Math.abs(offsetX) > 100) {
      onDismiss();
    } else {
      setOffsetX(0);
    }
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        transform: `translateX(${offsetX}px)`,
        opacity: 1 - Math.abs(offsetX) / 300,
        transition: isDragging ? "none" : "transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.3s ease",
        touchAction: "none",
      }}
      className={`cursor-grab active:cursor-grabbing ${className}`}
    >
      {children}
    </div>
  );
}

function Splash({ theme, onComplete }: { theme: "light" | "dark"; onComplete: () => void }) {
  const [isVisible, setIsVisible] = useState(false);
  const [isFadingOut, setIsFadingOut] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  const videoSrc = theme === "dark" ? darkSplashVideo : lightSplashVideo;
  const bgColor = theme === "dark" ? "#000000" : "#ffffff";

  const handleEnded = () => {
    setIsFadingOut(true);
    setTimeout(onComplete, 500);
  };

  return (
    <div
      className={`fixed inset-0 z-[100] flex items-center justify-center overflow-hidden transition-opacity duration-500 ${isFadingOut ? "opacity-0" : "opacity-100"}`}
      style={{ backgroundColor: bgColor }}
    >
      <video
        ref={videoRef}
        src={videoSrc}
        autoPlay
        muted
        playsInline
        webkit-playsinline="true"
        preload="auto"
        onPlaying={() => setIsVisible(true)}
        onEnded={handleEnded}
        className={`h-full w-full object-cover transition-opacity duration-300 ${isVisible ? "opacity-100" : "opacity-0"}`}
      />
    </div>
  );
}

function App() {
  const isAndroid = isAndroidDevice();
  const [showSplash, setShowSplash] = useState(true);
  const [view, setView] = useState<View>("unlock");
  const [activeTab, setActiveTab] = useState<ReadyTab>("home");
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [address, setAddress] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("zen-wallet-address") || "" : ""));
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
  const [statusMessage, setStatusMessage] = useState("");
  const [sendPinInput, setSendPinInput] = useState("");
  const [sendPinError, setSendPinError] = useState("");
  const [isSendPinConfirmOpen, setIsSendPinConfirmOpen] = useState(false);
  const [recipientInput, setRecipientInput] = useState("");
  const [amountZen, setAmountZen] = useState("");
  const [qrRecipientLocked, setQrRecipientLocked] = useState(false);
  const [sendMode, setSendMode] = useState<SendMode>("keyboard");
  const [scannerMessage, setScannerMessage] = useState(DEFAULT_SCANNER_MESSAGE);
  const [receiveAmountZen, setReceiveAmountZen] = useState("");
  const [copyFeedback, setCopyFeedback] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [activeHistoryTxId, setActiveHistoryTxId] = useState("");
  const [showFullBalance, setShowFullBalance] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [isPullDragging, setIsPullDragging] = useState(false);
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [qrAmountLocked, setQrAmountLocked] = useState(false);
  const [history, setHistory] = useState<TransactionHistoryEntry[]>([]);
  const [historySearch, setHistorySearch] = useState("");
  const [contacts, setContacts] = useState<Contact[]>(loadStoredContacts);
  const [contactsSearch, setContactsSearch] = useState("");
  const [activeContactKey, setActiveContactKey] = useState("");
  const [isAddContactOpen, setIsAddContactOpen] = useState(false);
  const [deletingContact, setDeletingContact] = useState<Contact | null>(null);
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);
  const [isLogoutPinOpen, setIsLogoutPinOpen] = useState(false);
  const [logoutPinInput, setLogoutPinInput] = useState("");
  const [logoutPinError, setLogoutPinError] = useState("");
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [contactModalMode, setContactModalMode] = useState<ContactModalMode>("add");
  const [editingContactKey, setEditingContactKey] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactAddress, setContactAddress] = useState("");
  const [contactError, setContactError] = useState("");
  const [isAddressEditable, setIsAddressEditable] = useState(true);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);

  const [profileImage, setProfileImage] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return localStorage.getItem(PROFILE_IMAGE_STORAGE_KEY) || null;
  });

  const [theme, setTheme] = useState<"light" | "dark">(() => {
    if (typeof window === "undefined") return "light";
    return (localStorage.getItem("zen-theme") as "light" | "dark") || "light";
  });

  const [mnemonicPin, setMnemonicPin] = useState("");
  const [mnemonicPinConfirm, setMnemonicPinConfirm] = useState("");
  const [pinSetupStep, setPinSetupStep] = useState<1 | 2>(1);
  const [displayName, setDisplayName] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("zen-wallet-display-name") || "" : ""));
  const [mnemonicPinInput, setMnemonicPinInput] = useState("");
  const [authenticatedMnemonic, setAuthenticatedMnemonic] = useState("");
  const [isMnemonicLoading, setIsMnemonicLoading] = useState(false);

  const [nodeAddress, setNodeAddress] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("zen-wallet-node-address") || "" : ""));
  const [isNodeSettingsOpen, setIsNodeSettingsOpen] = useState(false);
  const [isUpdatingNode, setIsUpdatingNode] = useState(false);
  const [pendingDeepLink, setPendingDeepLink] = useState<string | null>(null);
  const [pendingHistoryRoute, setPendingHistoryRoute] = useState(false);

  const scannerVideoRef = useRef<HTMLVideoElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const profileImageInputRef = useRef<HTMLInputElement | null>(null);
  const qrScannerRef = useRef<QrScanner | null>(null);
  const notificationPermissionRequestedRef = useRef(false);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const pullStartYRef = useRef<number | null>(null);

  // Apply theme immediately to avoid flash
  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("zen-theme", theme);
  }, [theme]);

  useEffect(() => {
    void checkStatus();
  }, []);

  useEffect(() => {
    let unlisten: any;
    void (async () => {
      try {
        unlisten = await onAction(() => {
          setPendingHistoryRoute(true);
        });
      } catch (e) {
        console.error("Failed to setup notification action:", e);
      }
    })();
    return () => {
      if (unlisten && typeof unlisten === "function") unlisten();
      else if (unlisten && typeof unlisten.unlisten === "function") void unlisten.unlisten();
    };
  }, []);

  useEffect(() => {
    if (pendingHistoryRoute && isReadyWalletView(view)) {
      setView("history");
      setActiveTab("history");
      setPendingHistoryRoute(false);
      void loadTransactionHistory();
    }
  }, [pendingHistoryRoute, view]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        unlisten = await listen("refresh-history", () => {
          if (isReadyWalletView(view)) {
            void loadTransactionHistory();
            void refresh();
          }
        });
      } catch (e) {
        console.error("Failed to setup refresh-history listener:", e);
      }
    })();
    return () => {
      if (unlisten) unlisten();
    };
  }, [view]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(contacts));
    void invoke("update_contacts", { contacts }).catch(console.error);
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
    if (!statusMessage) return;

    const timeout = window.setTimeout(() => {
      setStatusMessage("");
    }, 3000);

    return () => window.clearTimeout(timeout);
  }, [statusMessage]);

  useEffect(() => {
    return () => {
      void invoke("set_window_protection", { protected: false });
    };
  }, [view]);

  useEffect(() => {
    const walletReady = isReadyWalletView(view);
    if (!walletReady) return;

    const isConnectionError = errorMessage.includes("Node connection failed");
    const intervalTime = isConnectionError ? 3000 : 10000;

    const interval = window.setInterval(() => {
      void refresh();
    }, intervalTime);

    return () => window.clearInterval(interval);
  }, [view, errorMessage]);

  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;

    const queueDeepLink = (url: string) => {
      if (!parseZenRequest(url)) return;
      setPendingDeepLink(url);
    };

    const registerDeepLinks = async () => {
      try {
        const currentUrls = await getCurrentDeepLinks();
        if (!mounted) return;
        currentUrls?.forEach(queueDeepLink);
      } catch {
        // Ignore platforms where no deep link payload is available at startup.
      }

      try {
        unlisten = await onOpenUrl((urls) => {
          urls.forEach(queueDeepLink);
        });
      } catch {
        // Ignore platforms without live deep link events.
      }
    };

    void registerDeepLinks();

    return () => {
      mounted = false;
      void unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!pendingDeepLink || !isReadyWalletView(view)) return;
    applyExternalRecipientValue(pendingDeepLink);
    setSendMode("keyboard");
    setPendingDeepLink(null);
  }, [pendingDeepLink, view]);

  useEffect(() => {
    if (view !== "send" || sendMode !== "scanner") return;

    const video = scannerVideoRef.current;
    if (!video) return;

    let cancelled = false;
    setScannerMessage("Requesting camera access...");

    const scanner = new QrScanner(
      video,
      (result) => {
        if (cancelled) return;
        applyExternalRecipientValue(result.data);
        setSendMode("keyboard");
      },
      {
        preferredCamera: "environment",
        returnDetailedScanResult: true,
      },
    );

    qrScannerRef.current = scanner;

    void scanner
      .start()
      .then(() => {
        if (cancelled) return;
        setScannerMessage(DEFAULT_SCANNER_MESSAGE);
      })
      .catch((error) => {
        if (cancelled) return;
        const message = getScannerErrorMessage(error);
        setScannerMessage(message);
        setErrorMessage(message);
      });

    return () => {
      cancelled = true;
      qrScannerRef.current = null;
      scanner.destroy();
    };
  }, [sendMode, view]);

  useEffect(() => {
    if (!isAndroid || notificationPermissionRequestedRef.current || !isReadyWalletView(view)) return;

    notificationPermissionRequestedRef.current = true;

    void (async () => {
      try {
        const granted = await isPermissionGranted();
        if (!granted) {
          await requestPermission();
        }
      } catch {
        // Notification permission is non-blocking for wallet usage.
      }
    })();
  }, [isAndroid, view]);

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
      // 1. Get offline-safe data first
      const addr = await invoke<string>("get_address");
      const name = await invoke<string>("get_display_name");
      const node = await invoke<string>("get_node_address");
      
      setAddress(addr);
      setDisplayName(name);
      setNodeAddress(node);
      
      // Persist to local storage for offline use
      if (typeof window !== "undefined") {
        localStorage.setItem("zen-wallet-address", addr);
        localStorage.setItem("zen-wallet-display-name", name);
        localStorage.setItem("zen-wallet-node-address", node);
      }

      // 2. Try to get online data (balance)
      try {
        const bal = await invoke<number>("refresh_balance");
        setBalance(bal);
        // Clear error only if EVERYTHING (including balance) succeeded
        setErrorMessage("");
      } catch (error) {
        // If balance fails, it's usually connection. 
        // We set error message but address/name/node are already set and visible.
        setErrorMessage(String(error));
      }
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function handleUpdateNode() {
    setIsUpdatingNode(true);
    setErrorMessage("");
    setStatusMessage("Connecting...");
    try {
      await invoke("update_node_address", { address: nodeAddress });
      setStatusMessage("Node connected and updated!");
      setIsNodeSettingsOpen(false);
      await loadWallet();
    } catch (error) {
      setStatusMessage("");
      setErrorMessage(String(error));
      const current = await invoke<string>("get_node_address");
      setNodeAddress(current);
    } finally {
      setIsUpdatingNode(false);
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
      
      // If we had an error and now succeeded, reload all data
      if (errorMessage.toLowerCase().includes("connection failed") || errorMessage.toLowerCase().includes("timed out")) {
        await loadWallet();
        const node = await invoke<string>("get_node_address");
        setErrorMessage("");
        setStatusMessage(`Node Connected at ${node}`);
      }
    } catch (error) {
      setErrorMessage(String(error));
    }
  }

  async function runPullRefresh() {
    if (isPullRefreshing) return;

    setIsPullRefreshing(true);
    setPullDistance(PULL_TRIGGER_DISTANCE);

    const startingBalance = balance;
    const deadline = Date.now() + PULL_REFRESH_TIMEOUT_MS;

    try {
      while (Date.now() < deadline) {
        const nextBalance = await invoke<number>("refresh_balance");
        setBalance(nextBalance);

        if (errorMessage && errorMessage.includes("Node connection failed")) {
          setErrorMessage("");
        }

        if (nextBalance > startingBalance) {
          break;
        }

        await new Promise((resolve) => window.setTimeout(resolve, PULL_REFRESH_POLL_MS));
      }
    } catch (error) {
      setErrorMessage(String(error));
    } finally {
      setIsPullRefreshing(false);
      setPullDistance(0);
    }
  }

  async function loadTransactionHistory() {
    try {
      const nextHistory = await invoke<TransactionHistoryEntry[]>("get_transaction_history");
      setHistory(nextHistory);
    } catch (error) {
      // Just log history errors, don't break the UI
      console.error("Failed to load history:", error);
    }
  }

  function resetReadyNavigation(nextView: Extract<View, "home" | "contacts" | "send" | "receive">) {
    setView(nextView);
    setActiveTab(nextView === "contacts" ? "contacts" : "home");
    setIsMenuOpen(false);
    setSelectedContact(null);
  }

  function handleHomePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (isPullRefreshing || (event.pointerType === "mouse" && event.button !== 0)) return;
    if ((contentScrollRef.current?.scrollTop ?? 0) > 0) return;

    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientY - bounds.top > PULL_START_ZONE_PX) return;

    pullStartYRef.current = event.clientY;
    setIsPullDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleHomePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!isPullDragging || pullStartYRef.current === null || isPullRefreshing) return;

    const deltaY = event.clientY - pullStartYRef.current;
    if (deltaY <= 0) {
      setPullDistance(0);
      return;
    }

    setPullDistance(Math.min(MAX_PULL_DISTANCE, deltaY * 0.6));
  }

  function handleHomePointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (!isPullDragging) return;

    setIsPullDragging(false);
    pullStartYRef.current = null;

    if (pullDistance >= PULL_TRIGGER_DISTANCE) {
      void runPullRefresh();
      return;
    }

    setPullDistance(0);
  }

  function openScannerSend() {
    setRecipientInput("");
    setAmountZen("");
    setQrRecipientLocked(false);
    setQrAmountLocked(false);
    setSelectedContact(null);
    setSendMode("scanner");
    setScannerMessage(DEFAULT_SCANNER_MESSAGE);
    setView("send");
    setActiveTab("home");
    setIsMenuOpen(false);
  }

  function normalizePinInput(value: string) {
    return value.replace(/\D/g, "").slice(0, PIN_LENGTH);
  }

  function toggleTheme() {
    setTheme((prev) => (prev === "light" ? "dark" : "light"));
    setIsMenuOpen(false);
  }

  function promptLogout() {
    setIsMenuOpen(false);
    setIsLogoutConfirmOpen(true);
  }

  async function handleLogout() {
    setIsLogoutConfirmOpen(false);
    setLogoutPinInput("");
    setLogoutPinError("");
    setIsLogoutPinOpen(true);
  }

  async function completeLogout() {
    setIsLoggingOut(true);

    try {
      await invoke("logout_wallet", { pin: logoutPinInput });
      clearLocalContacts();
      setAddress("");
      setBalance(0);
      setMnemonic("");
      setWalletDisplayName("");
      setImportMnemonic("");
      setPin("");
      setSetupPin("");
      setSetupPinConfirm("");
      setCurrentPin("");
      setNextPin("");
      setNextPinConfirm("");
      setPinFeedback("");
      setStatusMessage("");
      setSendPinInput("");
      setIsSendPinConfirmOpen(false);
      setRecipientInput("");
      setAmountZen("");
      setQrRecipientLocked(false);
      setSendMode("keyboard");
      setScannerMessage(DEFAULT_SCANNER_MESSAGE);
      setReceiveAmountZen("");
      setCopyFeedback("");
      setErrorMessage("");
      setActiveHistoryTxId("");
      setShowFullBalance(false);
      setIsSending(false);
      setQrAmountLocked(false);
      setHistory([]);
      setHistorySearch("");
      setContactsSearch("");
      setActiveContactKey("");
      setIsAddContactOpen(false);
      setDeletingContact(null);
      setIsLogoutConfirmOpen(false);
      setIsLogoutPinOpen(false);
      setLogoutPinInput("");
      setLogoutPinError("");
      setContactModalMode("add");
      setEditingContactKey("");
      setContactName("");
      setContactAddress("");
      setContactError("");
      setIsAddressEditable(true);
      setSelectedContact(null);
      setProfileImage(null);
      if (typeof window !== "undefined") {
        localStorage.removeItem(PROFILE_IMAGE_STORAGE_KEY);
      }
      setMnemonicPin("");
      setMnemonicPinConfirm("");
      setPinSetupStep(1);
      setDisplayName("");
      setMnemonicPinInput("");
      setAuthenticatedMnemonic("");
      setIsMnemonicLoading(false);
      setNodeAddress("");
      setIsNodeSettingsOpen(false);
      setIsUpdatingNode(false);
      setPendingDeepLink(null);
      setView("onboarding");
      setActiveTab("home");
    } catch (error) {
      setLogoutPinError(String(error));
    } finally {
      setIsLoggingOut(false);
    }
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
    if (mnemonicPin === setupPin) {
      setErrorMessage("Mnemonic PIN must be different from wallet PIN.");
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
    if (!isValidPin(currentPin) || !isValidPin(currentPin)) {
      setErrorMessage("PIN must be exactly 6 digits.");
      return;
    }

    if (nextPin !== nextPinConfirm) {
      setErrorMessage("New PINs do not match.");
      return;
    }

    try {
      await invoke("change_pin", { currentPin, new_pin: nextPin });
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
    setQrRecipientLocked(false);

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

  function applyExternalRecipientValue(value: string) {
    const normalized = value.trim();
    if (!normalized) return;

    const parsedRequest = parseZenRequest(normalized);
    setRecipientInput(parsedRequest?.address ?? normalized);
    setSelectedContact(null);
    setQrRecipientLocked(true);

    if (parsedRequest?.amount !== undefined) {
      setAmountZen(parsedRequest.amount);
      setQrAmountLocked(true);
    } else {
      setAmountZen("");
      setQrAmountLocked(false);
    }

    setScannerMessage(DEFAULT_SCANNER_MESSAGE);
    setView("send");
    setActiveTab("home");
    setIsMenuOpen(false);
  }

  async function handleGallerySelection(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const result = await QrScanner.scanImage(file, { returnDetailedScanResult: true });
      applyExternalRecipientValue(result.data);
      setSendMode("keyboard");
    } catch (error) {
      const message = getScannerErrorMessage(error);
      setErrorMessage(message);
    } finally {
      event.target.value = "";
    }
  }

  function handleProfileImageUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new window.Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const MAX_SIZE = 200;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_SIZE) {
            height *= MAX_SIZE / width;
            width = MAX_SIZE;
          }
        } else {
          if (height > MAX_SIZE) {
            width *= MAX_SIZE / height;
            height = MAX_SIZE;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
          setProfileImage(dataUrl);
          if (typeof window !== "undefined") {
            localStorage.setItem(PROFILE_IMAGE_STORAGE_KEY, dataUrl);
          }
        }
      };
      if (typeof e.target?.result === "string") {
        img.src = e.target.result;
      }
    };
    reader.readAsDataURL(file);
    event.target.value = "";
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
    if (typeof window === "undefined") return;
    localStorage.removeItem(CONTACTS_STORAGE_KEY);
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
    setIsAddressEditable(true);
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

    if (nextAddress.length !== ADDRESS_LENGTH) {
      setContactError(`Address must be exactly ${ADDRESS_LENGTH} characters.`);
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
    setQrRecipientLocked(false);
    setQrAmountLocked(false);
    setSelectedContact(contact);
    setSendMode("keyboard");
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

      await invoke("send_tx", { recipient, amount, walletPin: sendPinInput });
      setSendPinInput("");
      setSendPinError("");
      setIsSendPinConfirmOpen(false);
      resetReadyNavigation("home");
      await refresh();
      await loadTransactionHistory();
    } catch (error) {
      const message = String(error);
      if (message.includes("Invalid wallet PIN")) {
        setSendPinError("Invalid wallet PIN. Re-enter it.");
        return;
      }

      setSendPinInput("");
      setSendPinError("");
      setIsSendPinConfirmOpen(false);
      setErrorMessage(message);
    } finally {
      setIsSending(false);
    }
  }

  function promptSendConfirmation() {
    setSendPinInput("");
    setSendPinError("");
    setIsSendPinConfirmOpen(true);
  }

  const receiveQrValue = receiveAmountZen
    ? `zen:${address}?amount=${receiveAmountZen}`
    : `zen:${address}`;

  const readyView = isReadyWalletView(view);

  function renderProfile() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <div className="flex flex-col items-center justify-center py-4">
          <div className="relative">
            <div className="flex h-20 w-20 overflow-hidden items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100">
              {profileImage ? (
                <img src={profileImage} alt="Profile" className="h-full w-full object-cover" />
              ) : (
                <UserRound className="h-10 w-10" />
              )}
            </div>
            <button
              onClick={() => profileImageInputRef.current?.click()}
              className="absolute bottom-0 right-0 flex h-6 w-6 items-center justify-center rounded-full bg-neutral-950 text-white dark:bg-white dark:text-neutral-950 shadow-sm transition hover:scale-105 active:scale-95"
            >
              <Camera className="h-3 w-3" />
            </button>
            <input
              ref={profileImageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => void handleProfileImageUpload(event)}
            />
          </div>
          <h2 className="mt-4 text-2xl font-semibold text-neutral-950 dark:text-white">{displayName || "Zen User"}</h2>
          <div className="mt-2 flex items-center gap-2 rounded-full bg-neutral-100 dark:bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-600 dark:text-neutral-400">
            <span className="max-w-[180px] truncate">{truncateAddress(address)}</span>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(address);
                setCopyFeedback("Address copied");
              }}
              className="text-neutral-400 transition hover:text-neutral-950 dark:text-white"
            >
              {copyFeedback === "Address copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </button>
          </div>
        </div>

        <div className="mt-6 space-y-4">
          <div className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-5 shadow-sm">
            <h3 className="flex items-center gap-2 text-base font-semibold text-neutral-950 dark:text-white">
              <ShieldCheck className="h-5 w-5 text-emerald-600" />
              Mnemonic seed phrase
            </h3>
            <p className="mt-2 text-sm text-neutral-500 dark:text-neutral-400">Your mnemonic is the master key to your funds. Never share it.</p>

            {authenticatedMnemonic ? (
              <div className="mt-4 select-none rounded-[1.5rem] bg-neutral-50 dark:bg-neutral-900 p-4 font-mono text-sm leading-relaxed text-neutral-950 dark:text-white">
                <div className="flex flex-wrap gap-2">
                  {authenticatedMnemonic.split(" ").map((word, index) => (
                    <div key={index} className="flex gap-1.5 rounded-lg bg-white dark:bg-neutral-950 px-2 py-1 border border-neutral-200 dark:border-neutral-800">
                      <span className="text-neutral-400 dark:text-cyan-400">{index + 1}.</span>
                      <span className="font-semibold dark:text-green-400">{word}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-4 text-[10px] text-red-500 font-medium uppercase tracking-wider text-center">
                  Don't Screenshot or save these words over the internet
                </div>
              </div>
            ) : (
              <div className="mt-4">
                <label htmlFor="mnemonic-auth-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Enter Mnemonic PIN to view
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    id="mnemonic-auth-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={PIN_LENGTH}
                    className="w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-3 text-center text-xl tracking-[0.5em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
                    placeholder="******"
                    value={mnemonicPinInput}
                    onChange={(event) => setMnemonicPinInput(normalizePinInput(event.target.value))}
                  />
                  <button
                    disabled={!isValidPin(mnemonicPinInput) || isMnemonicLoading}
                    onClick={() => void handleMnemonicAuth()}
                    className="inline-flex items-center justify-center rounded-[1.5rem] bg-neutral-200 dark:bg-neutral-800 px-5 text-sm font-semibold text-black dark:text-white transition hover:bg-neutral-400 dark:hover:bg-neutral-500"
                  >
                    {isMnemonicLoading ? "..." : "Unlock"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            onClick={() => setIsNodeSettingsOpen(true)}
            className="flex w-full items-center justify-between rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-6 py-4 transition hover:bg-neutral-50 dark:hover:bg-neutral-900"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100">
                <Server className="h-5 w-5" />
              </div>
              <div className="text-left">
                <div className="text-sm font-semibold text-neutral-950 dark:text-white">Node Settings</div>
                <div className="text-xs text-neutral-500 dark:text-neutral-400">Manage connection</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono text-neutral-400">{nodeAddress}</span>
              <Settings className="h-4 w-4 text-neutral-400" />
            </div>
          </button>

          <button
            onClick={() => setView("pin-change")}
            className="flex w-full items-center justify-between rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-6 py-4 transition hover:bg-neutral-50 dark:hover:bg-neutral-900"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100">
                <Lock className="h-5 w-5" />
              </div>
              <div className="text-left">
                <div className="text-sm font-semibold text-neutral-950 dark:text-white">Change Wallet PIN</div>
                <div className="text-xs text-neutral-500 dark:text-neutral-400">Security settings</div>
              </div>
            </div>
            <ArrowLeft className="h-5 w-5 rotate-180 text-neutral-400" />
          </button>

          <button
            onClick={promptLogout}
            className="w-full rounded-[1.75rem] border border-red-200 bg-red-50 px-6 py-4 text-sm font-semibold text-red-600 transition hover:bg-red-100 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-400 dark:hover:bg-red-900/30"
          >
            Logout
          </button>
        </div>

        {isNodeSettingsOpen && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[1px] px-6">
            <div className="relative w-full max-w-[340px] rounded-[2.5rem] bg-white dark:bg-neutral-900 p-6 shadow-2xl animate-in zoom-in-95 duration-200">
              <h2 className="text-xl font-bold tracking-tight text-neutral-950 dark:text-white text-center">Node Address</h2>
              <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400 text-center">
                Enter your node address and port (e.g., 100.73.83.9:9000).
              </p>

              <div className="mt-6">
                <input
                  type="text"
                  placeholder="100.73.83.9:9000"
                  className="w-full bg-neutral-50 dark:bg-neutral-800 border-2 border-transparent focus:border-neutral-950 dark:focus:border-white rounded-2xl px-4 py-3 text-base font-mono font-semibold text-neutral-950 dark:text-white focus:outline-none transition-all"
                  value={nodeAddress}
                  onChange={(e) => setNodeAddress(e.target.value)}
                />
              </div>

              <div className="mt-8 grid grid-cols-2 gap-3">
                <button
                  onClick={() => setIsNodeSettingsOpen(false)}
                  className="rounded-2xl bg-neutral-100 dark:bg-neutral-800 py-3.5 text-sm font-bold text-neutral-950 dark:text-white transition active:scale-95"
                >
                  Cancel
                </button>
                <button
                  onClick={handleUpdateNode}
                  disabled={isUpdatingNode}
                  className="rounded-2xl bg-neutral-950 dark:bg-white text-white dark:text-black py-3.5 text-sm font-bold transition active:scale-95 disabled:opacity-20"
                >
                  {isUpdatingNode ? "..." : (nodeAddress.trim() === "" ? "Reset to Default" : "Save")}
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    );
  }

  function renderOnboarding() {
    return (
      <div className="flex flex-1 flex-col justify-center px-6 py-12 text-center">
        <div className="mt-8">
          <h1 className="text-3xl font-semibold text-neutral-950 dark:text-white">Zen Coin Wallet</h1>
        </div>
        <div className="mt-8 text-left">
          <label htmlFor="wallet-display-name" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
            Your name
          </label>
          <input
            id="wallet-display-name"
            type="text"
            maxLength={DISPLAY_NAME_LIMIT}
            className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
            placeholder="Enter your name"
            value={walletDisplayName}
            onChange={(event) => setWalletDisplayName(event.target.value)}
          />
          <div className="mt-2 text-right text-xs text-neutral-500 dark:text-neutral-400">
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
            className="flex items-center justify-center gap-3 rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-5 py-4 text-base font-semibold text-neutral-950 dark:text-white transition hover:bg-neutral-50 dark:hover:bg-neutral-900"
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
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-5 shadow-sm">
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white">Change Wallet PIN</h2>
          <div className="mt-5">
            <label htmlFor="current-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Current PIN
            </label>
            <input
              id="current-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={currentPin}
              onChange={(event) => setCurrentPin(normalizePinInput(event.target.value))}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="next-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              New PIN
            </label>
            <input
              id="next-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="******"
              value={nextPin}
              onChange={(event) => setNextPin(normalizePinInput(event.target.value))}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="next-pin-confirm" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Re-enter new PIN
            </label>
            <input
              id="next-pin-confirm"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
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
          <h2 className="text-2xl font-semibold text-neutral-950 dark:text-white">Backup Mnemonic</h2>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Write down these 12 words in order. This is the only way to recover your funds.
          </p>
        </div>
        <div className="mt-6 rounded-[2rem] border border-amber-200 bg-amber-50 p-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {mnemonic.split(" ").map((word, index) => (
              <div key={`${word}-${index}`} className="rounded-2xl bg-white dark:bg-neutral-950 px-3 py-2 text-left shadow-sm">
                <div className="text-xs text-amber-500 dark:text-cyan-400">{index + 1}</div>
                <div className="font-mono text-sm font-semibold text-amber-950 dark:text-green-400">{word}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-5 rounded-[1.5rem] bg-neutral-100 dark:bg-neutral-800 p-4 text-sm text-neutral-600 dark:text-neutral-400">
          <ShieldCheck className="mb-2 h-4 w-4 text-neutral-900 dark:text-neutral-100" />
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
            className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 dark:text-neutral-400 transition hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:text-neutral-100"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h2 className="text-2xl font-semibold text-neutral-950 dark:text-white">Import Wallet</h2>
        </div>
        <div className="mt-6 space-y-4">
          <div>
            <label htmlFor="import-display-name" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Your name
            </label>
            <input
              id="import-display-name"
              type="text"
              maxLength={DISPLAY_NAME_LIMIT}
              className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
              placeholder="Enter your name"
              value={walletDisplayName}
              onChange={(event) => setWalletDisplayName(event.target.value)}
            />
            <div className="mt-2 text-right text-xs text-neutral-500 dark:text-neutral-400">
              {walletDisplayName.trim().length}/{DISPLAY_NAME_LIMIT}
            </div>
          </div>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">Paste your 12-word mnemonic phrase below.</p>
          <textarea
            className="h-32 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 font-mono text-sm text-neutral-900 dark:text-neutral-100 focus:border-neutral-400 focus:outline-none"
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
              className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-500 dark:text-neutral-400 transition hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:text-neutral-100"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h2 className="text-2xl font-semibold text-neutral-950 dark:text-white">Set PIN</h2>
          </div>
          <div className="rounded-full bg-neutral-100 dark:bg-neutral-800 px-3 py-1 text-xs font-bold text-neutral-600 dark:text-neutral-400">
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
                ? "Used for daily tasks like unlocking your wallet and sending transactions. This is different from your mnemonic PIN."
                : "Used ONLY for accessing your 12-word recovery phrase. Keep this extra secure. You cannot change the mnemonic PIN later."}
            </p>
          </div>

          <div>
            <label htmlFor="setup-pin" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Enter {isStep1 ? "Wallet" : "Mnemonic"} PIN
            </label>
            <input
              id="setup-pin"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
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
            <label htmlFor="setup-pin-confirm" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
              Re-enter {isStep1 ? "Wallet" : "Mnemonic"} PIN
            </label>
            <input
              id="setup-pin-confirm"
              type="password"
              inputMode="numeric"
              maxLength={PIN_LENGTH}
              className="mt-2 w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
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
        <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-400">
          <Lock className="h-10 w-10" />
        </div>
        <div className="mt-8 space-y-2">
          <h1 className="text-2xl font-semibold text-neutral-950 dark:text-white">Wallet Locked</h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">Enter your PIN to unlock.</p>
        </div>
        <div className="mt-8 space-y-4">
          <input
            type="password"
            inputMode="numeric"
            maxLength={PIN_LENGTH}
            className="w-full rounded-[1.75rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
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
          <div className="flex items-center gap-2">
            <div className="text-xl font-semibold tracking-tight text-neutral-950 dark:text-white">Zen Coin Wallet</div>
          </div>
          <div className="w-10" />
        </div>

        {isMenuOpen && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setIsMenuOpen(false)} />
            <div className="absolute left-5 top-[4.5rem] z-20 w-36 rounded-2xl border border-neutral-200 bg-white p-2 shadow-lg dark:border-neutral-800 dark:bg-neutral-900">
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
              <div className="my-2 border-t border-neutral-200 dark:border-neutral-800" />
              <button
                onClick={promptLogout}
                className="w-full rounded-xl px-3 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
              >
                Logout
              </button>
            </div>
          </>
        )}
      </header>
    );
  }

  function renderHome() {
    const formatted = formatAmount(balance);
    const [amount, unit] = formatted.split(" ");
    
    // Truncation logic: if Zen and has more than 2 decimal places
    const isZen = unit === "Zen";
    const parts = amount.split(".");
    const hasManyDecimals = isZen && parts.length > 1 && parts[1].length > 2;
    
    const displayAmount = (!showFullBalance && hasManyDecimals) 
      ? `${parts[0]}.${parts[1].slice(0, 2)}` 
      : amount;

    return (
      <div
        className="relative flex flex-1 flex-col px-6 pb-8 pt-10"
        style={{ touchAction: "pan-x" }}
        onPointerDown={handleHomePointerDown}
        onPointerMove={handleHomePointerMove}
        onPointerUp={handleHomePointerEnd}
        onPointerCancel={handleHomePointerEnd}
      >
        <div
          className="pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2 transition-opacity duration-200"
          style={{ opacity: pullDistance > 0 || isPullRefreshing ? 1 : 0 }}
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/90 text-neutral-700 shadow-sm dark:bg-neutral-900/90 dark:text-neutral-200">
            <RefreshCw
              className={`h-5 w-5 ${isPullRefreshing ? "animate-spin" : ""}`}
              style={isPullRefreshing ? undefined : { transform: `rotate(${pullDistance * 4}deg)` }}
            />
          </div>
        </div>

        <div
          className="flex flex-1 flex-col justify-between"
          style={{
            transform: `translateY(${pullDistance}px)`,
            transition: isPullDragging || isPullRefreshing ? "none" : "transform 0.2s ease",
          }}
        >
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <button 
              onClick={() => setShowFullBalance(!showFullBalance)}
              className={`flex flex-col items-center transition-all duration-300 active:scale-95 ${showFullBalance ? "gap-2" : "gap-0"}`}
            >
              <div className="flex items-end text-neutral-950 dark:text-white">
                <span className={`${showFullBalance ? "text-4xl" : "text-6xl"} font-semibold leading-none tracking-tight transition-all duration-300`}>
                  {displayAmount}
                  {!showFullBalance && hasManyDecimals && (
                    <span className="text-neutral-300 dark:text-neutral-600 transition-colors">..</span>
                  )}
                </span>
                {!showFullBalance && (
                  <span className="ml-3 pb-2 text-3xl font-medium transition-all duration-300">
                    {unit}
                  </span>
                )}
              </div>
              {showFullBalance && (
                <div className="text-2xl font-medium text-neutral-400 dark:text-neutral-500 animate-in fade-in slide-in-from-top-1 duration-300">
                  {unit}
                </div>
              )}
            </button>
            
            <div className="mt-4 inline-flex items-center gap-2 rounded-full bg-neutral-100 dark:bg-neutral-800 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-400">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              Wallet Balance
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <button
              onClick={() => resetReadyNavigation("receive")}
              className="rounded-[1.75rem] bg-neutral-100 dark:bg-neutral-800 px-5 py-4 text-lg font-medium text-neutral-950 dark:text-white transition hover:bg-neutral-200 dark:hover:bg-neutral-700"
            >
              Receive
            </button>
            <button
              onClick={() => openScannerSend()}
              className="rounded-[1.75rem] bg-neutral-950 px-5 py-4 text-lg font-medium text-white transition hover:bg-neutral-800 dark:bg-white dark:text-black dark:hover:bg-neutral-200"
            >
              Send
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderContacts() {
    const normalizedSearch = contactsSearch.trim().toLowerCase();
    const filteredContacts = contacts.filter((contact) => {
      if (!normalizedSearch) return true;
      return (
        contact.name.toLowerCase().includes(normalizedSearch) ||
        contact.address.toLowerCase().includes(normalizedSearch)
      );
    });

    return (
      <div className="relative flex flex-1 flex-col px-6 pb-24 pt-6">
        <div>
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white">Contacts</h2>
          <input
            type="text"
            placeholder="Search by name or address"
            className="mt-4 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
            value={contactsSearch}
            onChange={(event) => setContactsSearch(event.target.value)}
          />
        </div>

        <div className="mt-6 space-y-4">
          {filteredContacts.length === 0 ? (
            <div className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-5 py-6 text-sm text-neutral-500 dark:text-neutral-400 shadow-sm text-center">
              {contacts.length === 0 ? "No contacts yet." : "No matching contacts found."}
            </div>
          ) : (
            filteredContacts.map((contact) => {
              const isExpanded = activeContactKey === contact.address;
              return (
                <div
                  key={contact.address}
                  className={`group relative rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-2 shadow-sm transition-all duration-200 ${
                    isExpanded ? "border-neutral-400 dark:border-neutral-600" : "hover:border-neutral-300 dark:hover:border-neutral-700"
                  }`}
                >
                  <button
                    onClick={() => setActiveContactKey(isExpanded ? "" : contact.address)}
                    className="flex w-full items-center gap-3 p-3 text-left"
                  >
                    <div className="inline-flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400">
                      <Users className="h-6 w-6" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="truncate text-base font-semibold text-neutral-950 dark:text-white">{contact.name}</div>
                      <div className="truncate text-xs text-neutral-500 dark:text-neutral-400">{truncateAddress(contact.address)}</div>
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="mt-1 flex gap-2 p-2 pt-0 animate-in fade-in slide-in-from-top-2 duration-200">
                      <button
                        onClick={() => openSendForContact(contact)}
                        className="flex-1 rounded-[1.25rem] bg-neutral-950 dark:bg-white py-3 text-sm font-semibold text-white dark:text-black transition hover:bg-neutral-800 dark:hover:bg-neutral-200"
                      >
                        Send
                      </button>
                      <button
                        onClick={() => openEditContact(contact)}
                        className="flex-1 rounded-[1.25rem] bg-neutral-100 dark:bg-neutral-800 py-3 text-sm font-semibold text-neutral-950 dark:text-white transition hover:bg-neutral-200 dark:hover:bg-neutral-700"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => setDeletingContact(contact)}
                        className="flex-1 rounded-[1.25rem] bg-red-50 dark:bg-red-900/20 py-3 text-sm font-semibold text-red-600 dark:text-red-400 transition hover:bg-red-100 dark:hover:bg-red-900/40"
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <button
          onClick={openAddContact}
          className="absolute bottom-8 right-6 inline-flex h-14 w-14 items-center justify-center rounded-full bg-neutral-950 text-white shadow-lg transition hover:bg-neutral-800 dark:bg-white dark:text-black dark:hover:bg-neutral-200"
          aria-label="Add contact"
        >
          <Plus className="h-6 w-6" />
        </button>
      </div>
    );
  }

  function renderDeleteConfirmation() {
    if (!deletingContact) return null;

    return (
      <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/60 px-6">
        <div className="w-full max-w-[320px] rounded-[2rem] bg-white dark:bg-neutral-900 p-6 shadow-2xl animate-in zoom-in-95 duration-200">
          <h2 className="text-xl font-bold text-neutral-950 dark:text-white text-center">Delete this Contact?</h2>
          <p className="mt-3 text-sm text-neutral-500 dark:text-neutral-400 text-center">
            Are you sure you want to delete <span className="font-semibold text-neutral-900 dark:text-neutral-200">{deletingContact.name}</span>?
          </p>
          <div className="mt-8 grid grid-cols-2 gap-3">
            <button
              onClick={() => setDeletingContact(null)}
              className="rounded-[1.25rem] bg-neutral-100 dark:bg-neutral-800 py-4 text-sm font-bold text-neutral-950 dark:text-white transition active:scale-95"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                deleteContact(deletingContact);
                setDeletingContact(null);
              }}
              className="rounded-[1.25rem] bg-red-600 py-4 text-sm font-bold text-white transition active:scale-95 shadow-lg shadow-red-600/20"
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderContactModal() {
    return (
      <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[1px] px-6">
        <div className="absolute inset-0" onClick={closeAddContact} />

        <div className="relative w-full max-w-[340px] rounded-[2.5rem] bg-white dark:bg-neutral-900 shadow-2xl animate-in zoom-in-95 duration-200 flex flex-col overflow-hidden">
          <div className="px-6 pt-8">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold tracking-tight text-neutral-950 dark:text-white">
                {contactModalMode === "edit" ? "Edit Contact" : "New Contact"}
              </h2>
              {!isAddressEditable && contactModalMode === "add" && (
                <span className="rounded-full bg-blue-50 dark:bg-blue-900/20 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  History
                </span>
              )}
            </div>

            <div className="mt-6 space-y-5">
              <div>
                <label htmlFor="contact-name" className="text-[10px] font-bold uppercase tracking-widest text-neutral-400 dark:text-neutral-500 ml-1">
                  Name
                </label>
                <input
                  id="contact-name"
                  type="text"
                  autoFocus
                  placeholder="Enter name"
                  className="mt-1.5 w-full bg-neutral-50 dark:bg-neutral-800 border-2 border-transparent focus:border-neutral-950 dark:focus:border-white rounded-2xl px-4 py-3 text-base font-semibold text-neutral-950 dark:text-white placeholder:text-neutral-300 dark:placeholder:text-neutral-600 focus:outline-none transition-all"
                  value={contactName}
                  onChange={(event) => setContactName(event.target.value)}
                />
              </div>

              <div>
                <label htmlFor="contact-address" className="text-[10px] font-bold uppercase tracking-widest text-neutral-400 dark:text-neutral-500 ml-1">
                  Address
                </label>
                {isAddressEditable ? (
                  <>
                    <input
                      id="contact-address"
                      type="text"
                      placeholder="Enter address"
                      className="mt-1.5 w-full bg-neutral-50 dark:bg-neutral-800 border-2 border-transparent focus:border-neutral-950 dark:focus:border-white rounded-2xl px-4 py-3 text-base font-semibold text-neutral-950 dark:text-white placeholder:text-neutral-300 dark:placeholder:text-neutral-600 focus:outline-none transition-all"
                      value={contactAddress}
                      onChange={(event) => {
                        setContactAddress(event.target.value.trim());
                        if (contactError) setContactError("");
                      }}
                    />
                    <div className="mt-2 text-right text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                      {contactAddress.length}/{ADDRESS_LENGTH}
                    </div>
                  </>
                ) : (
                  <div className="mt-1.5 flex items-center gap-3 bg-neutral-100 dark:bg-neutral-800/50 rounded-2xl px-4 py-3">
                    <p className="flex-1 truncate font-mono text-xs text-neutral-500 dark:text-neutral-400">
                      {contactAddress}
                    </p>
                    <Lock className="h-4 w-4 text-neutral-400 dark:text-neutral-600" />
                  </div>
                )}
              </div>
            </div>

            {contactError && (
              <div className="mt-4 rounded-xl bg-red-50 dark:bg-red-900/20 p-3 flex items-center gap-2">
                <p className="text-xs font-bold text-red-600 dark:text-red-400">{contactError}</p>
              </div>
            )}
          </div>

          <div className="mt-8 grid grid-cols-2 gap-2 p-4 pt-0">
            <button
              onClick={closeAddContact}
              className="rounded-2xl bg-neutral-100 dark:bg-neutral-800 py-3.5 text-sm font-bold text-neutral-950 dark:text-white transition active:scale-95"
            >
              Cancel
            </button>
            <button
              onClick={handleSaveContact}
              disabled={!contactName.trim() || contactAddress.trim().length !== ADDRESS_LENGTH}
              className="rounded-2xl bg-neutral-950 dark:bg-white text-white dark:text-black py-3.5 text-sm font-bold transition active:scale-95 disabled:opacity-20"
            >
              {contactModalMode === "edit" ? "Update" : "Save"}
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
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-5 shadow-sm">
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white">Receive Zen</h2>

          <div className="mt-6 flex flex-col items-center">
            <div className="relative p-4 bg-white rounded-3xl shadow-xl shadow-black/5 dark:shadow-none border border-neutral-100 dark:border-neutral-800">
              <QRCodeCanvas
                value={receiveQrValue}
                size={220}
                level="H"
                includeMargin={false}
                className="rounded-lg"
              />
            </div>
            <div className="mt-4 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-neutral-400 dark:text-neutral-500">
              <div className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Scan to Pay
            </div>
          </div>

          <div className="mt-8">
            <label className="text-[10px] font-bold uppercase tracking-widest text-neutral-400 dark:text-neutral-500 ml-1">
              Your Wallet Address
            </label>
            <div className="mt-2 group relative">
              <div className="absolute inset-0 bg-neutral-50 dark:bg-neutral-900 rounded-2xl blur-sm transition-opacity opacity-0 group-hover:opacity-100" />
              <div className="relative rounded-2xl bg-neutral-50 dark:bg-neutral-900 px-4 py-4 font-mono text-[11px] text-center break-all text-neutral-700 dark:text-neutral-300 leading-relaxed border border-transparent dark:border-neutral-800">
                {address}
              </div>
            </div>
          </div>

          <div className="mt-6">
            <label htmlFor="receive-amount" className="text-[10px] font-bold uppercase tracking-widest text-neutral-400 dark:text-neutral-500 ml-1">
              Request Amount (Optional)
            </label>
            <div className="relative mt-2">
              <input
                id="receive-amount"
                type="text"
                inputMode="decimal"
                placeholder="0.00"
                className="w-full rounded-2xl border-2 border-neutral-100 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-base font-bold text-neutral-950 dark:text-white focus:border-neutral-950 dark:focus:border-white focus:outline-none transition-all pr-14"
                value={receiveAmountZen}
                onChange={(event) => handleReceiveAmountChange(event.target.value)}
              />
              <div className="absolute right-4 top-1/2 -translate-y-1/2 font-bold text-neutral-300 dark:text-neutral-600">
                ZEN
              </div>
            </div>
          </div>

          <div className="mt-8 flex flex-col gap-3">
            <button
              onClick={handleCopyAddress}
              className="flex w-full items-center justify-center gap-3 rounded-2xl bg-neutral-950 dark:bg-white px-5 py-4 text-sm font-bold text-white dark:text-black transition active:scale-95 shadow-lg shadow-black/10"
            >
              {copyFeedback === "Address copied" ? (
                <>
                  <Check className="h-4 w-4" />
                  Copied to Clipboard
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" />
                  Copy Address
                </>
              )}
            </button>
          </div>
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
          <h2 className="text-xl font-semibold text-neutral-950 dark:text-white">History</h2>
          <input
            type="text"
            placeholder="Search by address, contact, or direction"
            className="mt-4 w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 text-base text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none"
            value={historySearch}
            onChange={(event) => setHistorySearch(event.target.value)}
          />
        </div>
        <div className="mt-4 flex-1 space-y-3 overflow-y-auto pr-1">
          {filteredHistory.length === 0 ? (
            <div className="rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-5 py-6 text-sm text-neutral-500 dark:text-neutral-400 shadow-sm">
              No transactions found
            </div>
          ) : (
            filteredHistory.map((entry) => {
              const directionIn = entry.direction === "in";
              const contact = contacts.find(c => c.address === entry.relatedAddress);
              const contactName = contact?.name;
              const isKnownContact = Boolean(contactName);
              const isExpanded = activeHistoryTxId === entry.txId;

              return (
                <div
                  key={`${entry.direction}-${entry.txId}`}
                  className={`group relative rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-sm transition-all duration-200 ${
                    isExpanded ? "border-neutral-400 dark:border-neutral-600" : "hover:border-neutral-300 dark:hover:border-neutral-700"
                  }`}
                >
                  <div
                    onClick={() => setActiveHistoryTxId(isExpanded ? "" : entry.txId)}
                    className="flex w-full cursor-pointer items-start justify-between gap-4 p-5 text-left"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isKnownContact) {
                            setView("contacts");
                            setActiveTab("contacts");
                            setActiveContactKey(entry.relatedAddress);
                          } else {
                            openAddContactForAddress(entry.relatedAddress);
                          }
                        }}
                        className={`mt-0.5 inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105 active:scale-95 ${isKnownContact ? "bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400" : "bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400"}`}
                        title={isKnownContact ? "View contact" : "Add to contacts"}
                      >
                        {isKnownContact ? <Users className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                      </button>
                      <div className="min-w-0">
                        <div className="mb-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                          {directionIn ? "Received from" : "Sent to"}
                        </div>
                        {contactName ? (
                          <div className="truncate text-sm font-medium text-neutral-950 dark:text-white">
                            {contactName}
                          </div>
                        ) : (
                          <div className={`font-medium text-neutral-950 dark:text-white transition-all duration-300 overflow-hidden ${
                            isExpanded ? "max-h-[80px] text-[11px] break-all leading-relaxed" : "max-h-[20px] text-sm"
                          }`}>
                            {isExpanded ? entry.relatedAddress : truncateAddress(entry.relatedAddress)}
                          </div>
                        )}
                        <div className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">{formatHistoryTimestamp(entry.timestamp)}</div>
                      </div>
                    </div>
                    <div className={`text-sm font-semibold ${directionIn ? "text-emerald-600" : "text-red-600"}`}>
                      {directionIn ? "+" : "-"}
                      {formatAmount(Math.abs(entry.amount))}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-1 flex flex-col gap-2 p-2 pt-0 animate-in fade-in slide-in-from-top-2 duration-200">
                      <div className="flex gap-2 w-full">
                        <button
                        onClick={() => {
                          if (contact) {
                            openSendForContact(contact);
                          } else {
                            setRecipientInput(entry.relatedAddress);
                            setAmountZen("");
                            setQrRecipientLocked(false);
                            setQrAmountLocked(false);
                            setSelectedContact(null);
                            setSendMode("keyboard");
                            setView("send");
                            setActiveTab("home");
                            setIsMenuOpen(false);
                          }
                        }}
                        className="flex-1 rounded-[1.25rem] bg-neutral-950 dark:bg-white py-3 text-sm font-semibold text-white dark:text-black transition hover:bg-neutral-800 dark:hover:bg-neutral-200"
                      >
                        Send
                      </button>
                      <button
                        onClick={() => {
                          if (contact) {
                            openEditContact(contact);
                          } else {
                            openAddContactForAddress(entry.relatedAddress);
                          }
                        }}
                        className="flex-1 rounded-[1.25rem] bg-neutral-100 dark:bg-neutral-800 py-3 text-sm font-semibold text-neutral-950 dark:text-white transition hover:bg-neutral-200 dark:hover:bg-neutral-700"
                      >
                        {isKnownContact ? "Edit" : "Add"}
                      </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  }

  function renderSend() {
    return (
      <div className="flex flex-1 flex-col px-6 pb-8 pt-6">
        <button
          onClick={() => resetReadyNavigation("home")}
          className="inline-flex w-fit items-center gap-2 rounded-full px-1 py-1 text-sm font-medium text-neutral-600 dark:text-neutral-400 transition hover:text-neutral-950 dark:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
        {sendMode === "scanner" ? (
          <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-5 shadow-sm">
            <div className="flex items-center gap-2 text-neutral-950 dark:text-white">
              <ScanLine className="h-5 w-5" />
              <h2 className="text-xl font-semibold">Scan Zen QR</h2>
            </div>
            <div className="mt-5 overflow-hidden rounded-[1.75rem] border border-neutral-200 bg-black dark:border-neutral-800">
              <video ref={scannerVideoRef} className="aspect-square w-full object-cover" muted playsInline />
            </div>
            <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-400">{scannerMessage}</p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                onClick={() => setSendMode("keyboard")}
                className="inline-flex items-center justify-center gap-2 rounded-[1.5rem] bg-neutral-950 px-4 py-4 text-sm font-semibold text-white transition hover:bg-neutral-800 dark:bg-white dark:text-black dark:hover:bg-neutral-200"
              >
                <Keyboard className="h-4 w-4" />
                Keyboard
              </button>
              <button
                onClick={() => galleryInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-2 rounded-[1.5rem] border border-neutral-200 bg-neutral-100 px-4 py-4 text-sm font-semibold text-neutral-950 transition hover:bg-neutral-200 dark:border-neutral-800 dark:bg-neutral-900 dark:text-white dark:hover:bg-neutral-800"
              >
                <Image className="h-4 w-4" />
                Gallery
              </button>
            </div>
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => void handleGallerySelection(event)}
            />
          </div>
        ) : (
          <div className="mt-5 rounded-[2rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-5 shadow-sm">
            <h2 className="text-xl font-semibold text-neutral-950 dark:text-white">Send Zen</h2>
            <div className="mt-5">
              {selectedContact ? (
                <>
                  <div className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                    Address: <span className="font-semibold text-neutral-950 dark:text-white">{selectedContact.name}</span>
                  </div>
                  <div className="mt-2 rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900 px-4 py-4 font-mono text-base text-neutral-500 dark:text-neutral-400">
                    {truncateAddress(recipientInput)}
                  </div>
                </>
              ) : (
                <>
                  <label htmlFor="send-recipient" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                    Address
                  </label>
                  <div className="relative mt-2">
                  <input
                    id="send-recipient"
                    type="text"
                    placeholder="xxxx....."
                    disabled={qrRecipientLocked}
                    className="w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 pr-12 text-base text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none disabled:bg-neutral-100 dark:disabled:bg-neutral-900 disabled:text-neutral-500"
                    value={qrRecipientLocked ? truncateAddress(recipientInput) : recipientInput}
                    onChange={(event) => handleRecipientChange(event.target.value)}
                  />
                  {qrRecipientLocked && (
                    <Lock className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400 dark:text-neutral-500" />
                  )}
                  </div>
                </>
              )}
            </div>
            <div className="mt-4">
              <label htmlFor="send-amount" className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                Amount (zen)
              </label>
              <div className="relative mt-2">
                <input
                  id="send-amount"
                  type="text"
                  inputMode="decimal"
                  placeholder="0.0"
                  disabled={qrAmountLocked}
                  className="w-full rounded-[1.5rem] border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-4 pr-12 text-base text-neutral-950 dark:text-white focus:border-neutral-400 focus:outline-none disabled:bg-neutral-100 dark:bg-neutral-800 disabled:text-neutral-500"
                  value={amountZen}
                  onChange={(event) => setAmountZen(event.target.value)}
                />
                {qrAmountLocked && (
                  <Lock className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400 dark:text-neutral-500" />
                )}
              </div>
            </div>
            <button
              disabled={isSending}
              onClick={promptSendConfirmation}
              className="mt-6 w-full rounded-[1.75rem] bg-neutral-950 px-5 py-4 border border-neutral-100 text-base font-semibold text-white transition hover:bg-neutral-800 disabled:bg-neutral-300"
            >
              {isSending ? "Sending..." : "Send Transaction"}
            </button>
          </div>
        )}
      </div>
    );
  }

  function renderSendPinConfirmation() {
    if (!isSendPinConfirmOpen) return null;

    return (
      <div className="absolute inset-0 z-[70] flex items-center justify-center bg-black/60 px-6">
        <div className="w-full max-w-[320px] rounded-[2rem] bg-white p-6 shadow-2xl animate-in zoom-in-95 duration-200 dark:bg-neutral-900">
          <h2 className="text-center text-xl font-bold text-neutral-950 dark:text-white">Enter Wallet PIN</h2>
          <p className="mt-2 text-center text-sm text-neutral-500 dark:text-neutral-400">Confirm this transaction with your wallet PIN.</p>
          <input
            type="password"
            inputMode="numeric"
            maxLength={PIN_LENGTH}
            className="mt-6 w-full rounded-[1.5rem] border border-neutral-200 bg-white px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 focus:border-neutral-400 focus:outline-none dark:border-neutral-800 dark:bg-neutral-950 dark:text-white"
            placeholder="******"
            value={sendPinInput}
            onChange={(event) => {
              setSendPinInput(normalizePinInput(event.target.value));
              if (sendPinError) {
                setSendPinError("");
              }
            }}
          />
          {sendPinError && <div className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">{sendPinError}</div>}
          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              onClick={() => {
                setIsSendPinConfirmOpen(false);
                setSendPinInput("");
                setSendPinError("");
              }}
              disabled={isSending}
              className="rounded-[1.25rem] bg-neutral-100 py-4 text-sm font-bold text-neutral-950 transition active:scale-95 disabled:opacity-50 dark:bg-neutral-800 dark:text-white"
            >
              Cancel
            </button>
            <button
              onClick={() => void send()}
              disabled={!isValidPin(sendPinInput) || isSending}
              className="rounded-[1.25rem] bg-neutral-950 py-4 text-sm font-bold text-white transition active:scale-95 disabled:opacity-50 dark:bg-white dark:text-black"
            >
              {isSending ? "..." : "Confirm"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderLogoutConfirmation() {
    if (!isLogoutConfirmOpen) return null;

    return (
      <div className="absolute inset-0 z-[70] flex items-center justify-center bg-black/60 px-6">
        <div className="w-full max-w-[320px] rounded-[2rem] bg-white p-6 shadow-2xl animate-in zoom-in-95 duration-200 dark:bg-neutral-900">
          <h2 className="text-center text-xl font-bold text-neutral-950 dark:text-white">Do you want to Logout?</h2>
          <div className="mt-8 grid grid-cols-2 gap-3">
            <button
              onClick={() => setIsLogoutConfirmOpen(false)}
              disabled={isLoggingOut}
              className="rounded-[1.25rem] bg-neutral-100 py-4 text-sm font-bold text-neutral-950 transition active:scale-95 disabled:opacity-50 dark:bg-neutral-800 dark:text-white"
            >
              No
            </button>
            <button
              onClick={() => void handleLogout()}
              disabled={isLoggingOut}
              className="rounded-[1.25rem] bg-red-600 py-4 text-sm font-bold text-white transition active:scale-95 disabled:opacity-50"
            >
              {isLoggingOut ? "..." : "Yes"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderLogoutPinConfirmation() {
    if (!isLogoutPinOpen) return null;

    return (
      <div className="absolute inset-0 z-[70] flex items-center justify-center bg-black/60 px-6">
        <div className="w-full max-w-[320px] rounded-[2rem] bg-white p-6 shadow-2xl animate-in zoom-in-95 duration-200 dark:bg-neutral-900">
          <h2 className="text-center text-xl font-bold text-neutral-950 dark:text-white">Confirm Logout</h2>
          <p className="mt-2 text-center text-sm text-neutral-500 dark:text-neutral-400">Enter your wallet PIN to logout.</p>
          <input
            type="password"
            inputMode="numeric"
            maxLength={PIN_LENGTH}
            className="mt-6 w-full rounded-[1.5rem] border border-neutral-200 bg-white px-4 py-4 text-center text-2xl tracking-[0.8em] text-neutral-950 focus:border-neutral-400 focus:outline-none dark:border-neutral-800 dark:bg-neutral-950 dark:text-white"
            placeholder="******"
            value={logoutPinInput}
            onChange={(event) => {
              setLogoutPinInput(normalizePinInput(event.target.value));
              if (logoutPinError) {
                setLogoutPinError("");
              }
            }}
          />
          {logoutPinError && (
            <div className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {logoutPinError}
            </div>
          )}
          <div className="mt-6 grid grid-cols-2 gap-3">
            <button
              onClick={() => {
                setIsLogoutPinOpen(false);
                setLogoutPinInput("");
                setLogoutPinError("");
              }}
              disabled={isLoggingOut}
              className="rounded-[1.25rem] bg-neutral-100 py-4 text-sm font-bold text-neutral-950 transition active:scale-95 disabled:opacity-50 dark:bg-neutral-800 dark:text-white"
            >
              Cancel
            </button>
            <button
              onClick={() => void completeLogout()}
              disabled={!isValidPin(logoutPinInput) || isLoggingOut}
              className="rounded-[1.25rem] bg-red-600 py-4 text-sm font-bold text-white transition active:scale-95 disabled:opacity-50"
            >
              {isLoggingOut ? "..." : "Confirm"}
            </button>
          </div>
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
      <nav className="border-t border-neutral-200 dark:border-neutral-800 px-3 py-3">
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
                  active ? "text-neutral-950 dark:text-white" : "text-slate-400 hover:text-neutral-700 dark:text-neutral-300"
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
    <div className="h-screen w-screen bg-[linear-gradient(180deg,#f8fafc_0%,#f1f5f9_100%)] dark:bg-[linear-gradient(180deg,#0f172a_0%,#020617_100%)] md:p-6 overflow-hidden">
      <div className="mx-auto flex h-full w-full md:max-w-[400px] flex-col overflow-hidden bg-white dark:bg-neutral-950 md:rounded-[2.75rem] md:border-[6px] md:border-neutral-950 md:shadow-[0_32px_90px_rgba(15,23,42,0.18)] dark:md:border-neutral-800">
        {readyView && renderReadyHeader()}

        <main className="flex-1 flex flex-col overflow-hidden">
          {errorMessage && (
            <SwipeableBanner onDismiss={() => setErrorMessage("")}>
              <div className="mx-4 mt-4 rounded-[1.5rem] bg-red-50 px-4 py-3 text-sm text-red-600 dark:bg-red-900/20 dark:text-red-400 shadow-sm animate-in fade-in slide-in-from-top-2 duration-200">
                {errorMessage}
              </div>
            </SwipeableBanner>
          )}

          {statusMessage && (
            <SwipeableBanner onDismiss={() => setStatusMessage("")}>
              <div className="mx-4 mt-4 rounded-[1.5rem] bg-emerald-50 px-4 py-3 text-sm text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400 shadow-sm animate-in fade-in slide-in-from-top-2 duration-200 flex items-center gap-2">
                 {statusMessage === "Connecting..." ? (
                   <div className="h-3 w-3 rounded-full border-2 border-emerald-600 border-t-transparent animate-spin" />
                 ) : (
                   <Check className="h-4 w-4" />
                 )}
                 {statusMessage}
              </div>
            </SwipeableBanner>
          )}

          <div ref={contentScrollRef} className="flex-1 flex flex-col overflow-y-auto">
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
          </div>
        </main>

        {readyView && renderBottomTabs()}
        {isAddContactOpen && renderContactModal()}
        {deletingContact && renderDeleteConfirmation()}
        {readyView && renderSendPinConfirmation()}
        {readyView && renderLogoutConfirmation()}
        {readyView && renderLogoutPinConfirmation()}

        {showSplash && <Splash theme={theme} onComplete={() => setShowSplash(false)} />}
      </div>
    </div>
  );
}

export default App;
