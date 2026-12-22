import Capacitor
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class AppSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
}

final class MyWordsBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(MyWordsChatGPTPlugin())
    }
}
