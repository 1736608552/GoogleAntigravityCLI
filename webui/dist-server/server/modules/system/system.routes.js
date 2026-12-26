import express from 'express';
/** Creates thin system routes that delegate update execution to the service. */
export function createSystemRouter(systemUpdateService) {
    const router = express.Router();
    router.get('/antigravity-cli/status', async (_request, response, next) => {
        try {
            const status = await systemUpdateService.checkAntigravityCli();
            response.json(status);
        }
        catch (error) {
            next(error);
        }
    });
    router.post('/antigravity-cli/install', async (_request, response, next) => {
        try {
            const result = await systemUpdateService.installAntigravityCli();
            response.status(result.success ? 200 : 500).json(result);
        }
        catch (error) {
            next(error);
        }
    });
    router.post('/update', async (_request, response, next) => {
        try {
            const result = await systemUpdateService.updateSystem();
            response.status(result.success ? 200 : 500).json(result);
        }
        catch (error) {
            next(error);
        }
    });
    return router;
}
//# sourceMappingURL=system.routes.js.map