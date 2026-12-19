import { NextResponse } from "next/server";
import { requireSessionOrApiKey } from "@/lib/access";
import { isReportDay, previousReportDay } from "@/core/security/dailyReportFormat";
import { readSecurityDailyReport } from "@/core/security/dailyReport";

export async function GET(req: Request) {
    const auth = await requireSessionOrApiKey(req, ["security:read"]);
    if (auth.error) return auth.error;
    if (auth.user.role !== "ADMIN") {
        return new NextResponse("Forbidden", { status: 403 });
    }

    const url = new URL(req.url);
    const raw = (url.searchParams.get("date") || previousReportDay()).trim();
    if (!isReportDay(raw)) {
        return NextResponse.json({ error: "Fecha inválida. Usa YYYY-MM-DD." }, { status: 400 });
    }

    const report = await readSecurityDailyReport(raw);
    if (!report) {
        return NextResponse.json(
            { found: false, date: raw, message: "No hay informe de fallos para ese día." },
            { status: 404 }
        );
    }

    return NextResponse.json({ found: true, ...report });
}
