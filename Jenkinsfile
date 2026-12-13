
cat > Jenkinsfile <<'EOF'
pipeline {
    agent any

    tools {
        nodejs 'NodeJS-22'
    }

    stages {
        stage('Verify Environment') {
            steps {
                sh '''
                    set -eu
                    echo "Node.js:"
                    node --version
                    echo "NPM:"
                    npm --version
                    echo "Docker:"
                    docker --version
                    echo "Buildx:"
                    docker buildx version
                    echo "Git:"
                    git --version
                    echo "Curl:"
                    curl --version
                '''
            }
        }

        stage('Detect Changed Services') {
            steps {
                script {
                    def services = [
                        'auth-service',
                        'order-service',
                        'payment-service',
                        'frontend'
                    ]

                    def previous = env.GIT_PREVIOUS_SUCCESSFUL_COMMIT
                    def current = env.GIT_COMMIT ?: sh(
                        script: 'git rev-parse HEAD',
                        returnStdout: true
                    ).trim()

                    def changed = []

                    if (!previous ||
                        !(previous ==~ /[0-9a-fA-F]{7,40}/)) {
                        echo 'No valid previous successful commit. Building all services.'
                        changed = services
                    } else {
                        echo "Comparing commits: ${previous} -> ${current}"

                        def diffOutput = sh(
                            script: "git diff --name-only ${previous} ${current}",
                            returnStdout: true
                        ).trim()

                        def changedFiles = diffOutput
                            ? diffOutput.readLines()
                            : []

                        echo "Changed files: ${changedFiles}"

                        changed = services.findAll { service ->
                            changedFiles.any { file ->
                                file == service ||
                                file.startsWith("${service}/")
                            }
                        }
                    }

                    env.CHANGED_SERVICES = changed.join(',')

                    if (changed.isEmpty()) {
                        echo 'No service image changes detected.'
                    } else {
                        echo "Services to build: ${env.CHANGED_SERVICES}"
                    }
                }
            }
        }

        stage('Install Dependencies') {
            steps {
                sh '''
                    set -eu

                    for service in auth-service order-service payment-service frontend; do
                        echo "Installing dependencies: $service"
                        cd "$WORKSPACE/$service"
                        npm ci
                    done
                '''
            }
        }

        stage('Integration Tests') {
            steps {
                sh '''
                    set -eu
                    cd "$WORKSPACE"
                    node scripts/test.js
                '''
            }
        }

        stage('Build Changed Docker Images') {
            when {
                expression {
                    return env.CHANGED_SERVICES?.trim()?.length() > 0
                }
            }
            steps {
                sh '''
                    set -eu

                    for service in $(echo "$CHANGED_SERVICES" | tr ',' ' '); do
                        echo "Building only: $service"

                        docker buildx build \
                            --platform linux/amd64 \
                            --load \
                            -t "$service:$BUILD_NUMBER" \
                            "$WORKSPACE/$service"
                    done
                '''
            }
        }

        stage('Push Changed Docker Images') {
            when {
                expression {
                    return env.CHANGED_SERVICES?.trim()?.length() > 0
                }
            }
            steps {
                withCredentials([
                    usernamePassword(
                        credentialsId: 'dockerhub-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME',
                        passwordVariable: 'DOCKERHUB_TOKEN'
                    )
                ]) {
                    sh '''
                        set -eu
                        set +x

                        trap 'docker logout >/dev/null 2>&1 || true' EXIT

                        echo "$DOCKERHUB_TOKEN" | docker login \
                            -u "$DOCKERHUB_USERNAME" \
                            --password-stdin

                        for service in $(echo "$CHANGED_SERVICES" | tr ',' ' '); do
                            echo "Pushing only: $service"

                            docker tag \
                                "$service:$BUILD_NUMBER" \
                                "$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"

                            docker push \
                                "$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"
                        done
                    '''
                }
            }
        }

        stage('Deploy Changed Services to Render') {
            when {
                expression {
                    return env.CHANGED_SERVICES?.trim()?.length() > 0
                }
            }
            steps {
                withCredentials([
                    usernamePassword(
                        credentialsId: 'dockerhub-credentials',
                        usernameVariable: 'DOCKERHUB_USERNAME',
                        passwordVariable: 'DOCKERHUB_TOKEN'
                    ),
                    string(
                        credentialsId: 'render-auth-deploy-hook',
                        variable: 'RENDER_AUTH_HOOK'
                    ),
                    string(
                        credentialsId: 'render-order-deploy-hook',
                        variable: 'RENDER_ORDER_HOOK'
                    ),
                    string(
                        credentialsId: 'render-payment-deploy-hook',
                        variable: 'RENDER_PAYMENT_HOOK'
                    ),
                    string(
                        credentialsId: 'render-frontend-deploy-hook',
                        variable: 'RENDER_FRONTEND_HOOK'
                    )
                ]) {
                    sh '''
                        set -eu
                        set +x

                        for service in $(echo "$CHANGED_SERVICES" | tr ',' ' '); do

                            case "$service" in
                                auth-service)
                                    hook="$RENDER_AUTH_HOOK"
                                    ;;
                                order-service)
                                    hook="$RENDER_ORDER_HOOK"
                                    ;;
                                payment-service)
                                    hook="$RENDER_PAYMENT_HOOK"
                                    ;;
                                frontend)
                                    hook="$RENDER_FRONTEND_HOOK"
                                    ;;
                                *)
                                    echo "Unknown service: $service"
                                    exit 1
                                    ;;
                            esac

                            image_url="docker.io/$DOCKERHUB_USERNAME/$service:$BUILD_NUMBER"

                            echo "Triggering Render deployment for $service"
                            echo "Image: $image_url"

                            response=$(curl \
                                --fail \
                                --silent \
                                --show-error \
                                --get \
                                --data-urlencode "imgURL=$image_url" \
                                "$hook")

                            echo "Render accepted deployment for $service."
                            echo "$response"
                        done
                    '''
                }
            }
        }
    }

    post {
        success {
            echo 'CI/CD pipeline completed successfully.'
            echo 'Only changed services were built, pushed and deployed.'
        }

        failure {
            echo 'Pipeline failed. Check the console output.'
        }

        always {
            echo 'Jenkins pipeline execution finished.'
        }
    }
}
EOF
