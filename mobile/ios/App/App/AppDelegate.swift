import UIKit
import QuickLook
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class PhotoBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PhotoQuickLookPlugin())
    }
}

@objc(PhotoQuickLookPlugin)
final class PhotoQuickLookPlugin: CAPPlugin, CAPBridgedPlugin, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
    let identifier = "PhotoQuickLookPlugin"
    let jsName = "PhotoQuickLook"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)].compactMap { $0 }
    private var modelURL: URL?

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController,
                  presenter.presentedViewController == nil, self.modelURL == nil else {
                call.reject("Close the current preview and try again.")
                return
            }
            guard let encoded = call.getString("model"),
                  let data = Data(base64Encoded: encoded), data.starts(with: [0x50, 0x4B, 0x03, 0x04]) else {
                call.reject("The AR model could not be prepared.")
                return
            }

            let files = FileManager.default
            let folder = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let url = folder.appendingPathComponent("Photo Time Machine.usdz")
            do {
                try files.createDirectory(at: folder, withIntermediateDirectories: false)
                try data.write(to: url, options: .atomic)
            } catch {
                try? files.removeItem(at: folder)
                call.reject("The AR model could not be saved for preview.")
                return
            }

            self.modelURL = url
            let preview = QLPreviewController()
            preview.dataSource = self
            preview.delegate = self
            presenter.present(preview, animated: true) { call.resolve() }
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
        modelURL == nil ? 0 : 1
    }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        ARQuickLookPreviewItem(fileAt: modelURL ?? FileManager.default.temporaryDirectory)
    }

    func previewControllerDidDismiss(_ controller: QLPreviewController) {
        if let url = modelURL { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        modelURL = nil
    }
}
