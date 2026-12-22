import {Link} from "wouter";
import {Card, CardContent} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {AlertCircle} from "lucide-react";

export default function NotFound() {
    return (
        <div className="min-h-screen w-full flex items-center justify-center bg-background text-foreground">
            <Card className="w-full max-w-md mx-4">
                <CardContent className="pt-6">
                    <div className="flex items-center mb-4 gap-2">
                        <AlertCircle className="h-8 w-8 text-destructive"/>
                        <h1 className="text-2xl font-bold">Página não encontrada</h1>
                    </div>

                    <p className="mt-4 text-sm text-muted-foreground">
                        O endereço acessado não existe ou foi removido. Confira o link ou volte para o início.
                    </p>

                    <Button asChild className="mt-6">
                        <Link href="/">Voltar para o início</Link>
                    </Button>
                </CardContent>
            </Card>
        </div>
    );
}
