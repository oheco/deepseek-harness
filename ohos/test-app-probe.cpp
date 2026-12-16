// Exercise the exact probe from the compiled App. Never put credentials on argv or in diagnostics.
#include "broker_client.h"
#include <iostream>

int main() {
    using namespace dsh::broker;
    Inputs input;
    if (!std::getline(std::cin, input.origin) || !std::getline(std::cin, input.token) || input.token.empty()) return 2;
    Client client;
    const Result accepted = client.submit(Method::Probe, input).get();
    if (accepted.httpStatus != 200 || accepted.probeState != "ok" || !accepted.error.empty()) {
        std::cerr << "App probe failed: " << accepted.httpStatus << " " << accepted.probeState << '\n';
        return 3;
    }
    input.token += "-invalid";
    const Result rejected = client.submit(Method::Probe, input).get();
    if ((rejected.httpStatus == 401 && rejected.probeState == "unauthorized") ||
        (rejected.httpStatus == 403 && rejected.probeState == "forbidden")) return 0;
    std::cerr << "Unexpected rejection: " << rejected.httpStatus << " " << rejected.probeState << '\n';
    return 4;
}
