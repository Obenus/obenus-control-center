import type { Metadata } from "next";
import { Inter, Outfit } from "next/font/google";
import "./globals.css";
import NextAuthSessionProvider from "@/components/providers/NextAuthSessionProvider";
import { ThemeProvider } from "@/components/providers/ThemeProvider";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const outfit = Outfit({ subsets: ["latin"], variable: "--font-outfit", display: "swap" });

export const metadata: Metadata = {
    title: "Obenus Control Center",
    description: "Advanced VPS Management System",
};

export default function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    return (
        <html lang="es" className={`${inter.variable} ${outfit.variable} dark scroll-smooth h-full`} data-theme="night" suppressHydrationWarning>
            <body className="font-sans antialiased selection:bg-sky-500/30 h-full aurora-bg overflow-x-hidden">
                <ThemeProvider>
                    <NextAuthSessionProvider>{children}</NextAuthSessionProvider>
                </ThemeProvider>
            </body>
        </html>
    );
}
