import {
    Activity,
    AlertTriangle,
    BarChart3,
    Bell,
    Boxes,
    Calendar,
    CalendarClock,
    ClipboardList,
    CreditCard,
    FileText,
    FolderOpen,
    FormInput,
    HelpCircle,
    Image,
    Inbox,
    Kanban,
    KeyRound,
    LayoutDashboard,
    LifeBuoy,
    LogIn,
    Map,
    MessageSquare,
    Package,
    Radar,
    Receipt,
    Search,
    Server,
    Settings,
    Shield,
    ShoppingCart,
    Table2,
    UserCircle,
    Users,
    Webhook,
    Workflow,
    type LucideIcon,
} from "lucide-react";
import type { PanelId } from "./screens";

export type NavItem = { id: PanelId; name: string; icon: LucideIcon };
export type NavCategory = { id: string; label: string; items: NavItem[] };

/** Full template catalogue — OCC + generic SaaS screens for any Obenus project. */
export const NAV_CATEGORIES: NavCategory[] = [
    {
        id: "ops",
        label: "Operaciones",
        items: [
            { id: "dashboard", name: "Resumen", icon: LayoutDashboard },
            { id: "nodes", name: "Nodos", icon: Server },
            { id: "node-detail", name: "Detalle nodo", icon: Server },
            { id: "nova", name: "NOVA apps", icon: Radar },
            { id: "alerts", name: "Alertas", icon: AlertTriangle },
            { id: "schedules", name: "Rutinas", icon: CalendarClock },
            { id: "workflows", name: "Workflows", icon: Workflow },
        ],
    },
    {
        id: "observe",
        label: "Datos",
        items: [
            { id: "metrics", name: "Métricas", icon: Activity },
            { id: "analytics", name: "Analytics", icon: BarChart3 },
            { id: "reports", name: "Informes", icon: FileText },
            { id: "table", name: "Tabla densas", icon: Table2 },
            { id: "audit", name: "Auditoría", icon: ClipboardList },
        ],
    },
    {
        id: "work",
        label: "Trabajo",
        items: [
            { id: "kanban", name: "Kanban", icon: Kanban },
            { id: "calendar", name: "Calendario", icon: Calendar },
            { id: "inbox", name: "Inbox", icon: Inbox },
            { id: "chat", name: "Chat", icon: MessageSquare },
            { id: "files", name: "Archivos", icon: FolderOpen },
            { id: "gallery", name: "Galería", icon: Image },
            { id: "forms", name: "Formularios", icon: FormInput },
            { id: "search", name: "Búsqueda", icon: Search },
            { id: "map", name: "Mapa", icon: Map },
            { id: "notifications", name: "Notificaciones", icon: Bell },
        ],
    },
    {
        id: "commerce",
        label: "Negocio",
        items: [
            { id: "customers", name: "Clientes", icon: Users },
            { id: "crm", name: "Pipeline CRM", icon: Boxes },
            { id: "products", name: "Productos", icon: Package },
            { id: "orders", name: "Pedidos", icon: ShoppingCart },
            { id: "invoices", name: "Facturas", icon: Receipt },
            { id: "billing", name: "Billing", icon: CreditCard },
        ],
    },
    {
        id: "admin",
        label: "Sistema",
        items: [
            { id: "users", name: "Identidades", icon: Users },
            { id: "profile", name: "Perfil", icon: UserCircle },
            { id: "settings", name: "Configuración", icon: Settings },
            { id: "security", name: "Seguridad", icon: Shield },
            { id: "integrations", name: "Integraciones", icon: Webhook },
            { id: "api-keys", name: "API keys", icon: KeyRound },
            { id: "help", name: "Ayuda", icon: HelpCircle },
            { id: "onboarding", name: "Onboarding", icon: LifeBuoy },
            { id: "login", name: "Login", icon: LogIn },
            { id: "empty", name: "Vacío", icon: Inbox },
            { id: "error-404", name: "404", icon: AlertTriangle },
            { id: "error-500", name: "500", icon: AlertTriangle },
            { id: "maintenance", name: "Mantenimiento", icon: Settings },
        ],
    },
];

export const ALL_ITEMS = NAV_CATEGORIES.flatMap((c) => c.items);

export const MOBILE_PRIMARY: PanelId[] = ["dashboard", "nodes", "nova", "inbox"];