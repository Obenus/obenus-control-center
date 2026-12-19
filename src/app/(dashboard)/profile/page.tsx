import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { ProfileForm } from "./ProfileForm";
import { TwoFactorForm } from "../settings/TwoFactorForm";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
    const session = await getServerSession(authOptions);
    const name = session?.user?.name || "Usuario";

    return (
        <div className="max-w-3xl mx-auto space-y-8 animate-in fade-in duration-500">
            <div>
                <h1 className="text-3xl font-bold tracking-tight text-white mb-2 font-display">Mi perfil</h1>
                <p className="text-slate-400">
                    Hola, {name}. Aquí puedes actualizar tus datos de acceso y la seguridad de la cuenta.
                </p>
            </div>

            <ProfileForm />
            <TwoFactorForm />
        </div>
    );
}
